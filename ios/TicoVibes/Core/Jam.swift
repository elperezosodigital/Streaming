import Foundation
import Observation

/// Escuchar juntos (como Jam de Spotify o SharePlay): cada aparato toca la música por su cuenta y sigue lo que
/// dice el servidor: la misma canción, en el mismo segundo, en pausa o sonando. Cualquiera pone pausa, salta,
/// elige otra canción o agrega a la fila; lo que hace una persona les llega a las demás al instante.
@MainActor
@Observable
final class JamClient {
    static let shared = JamClient()

    private(set) var code: String?
    private(set) var state: Api.JamState?
    var error: String?

    @ObservationIgnored private var version = -1
    @ObservationIgnored private var listenTask: Task<Void, Never>?
    @ObservationIgnored private var watchTask: Task<Void, Never>?
    /// Cuándo se puso este aparato igual que la sesión: lo que pase justo después no se reenvía.
    @ObservationIgnored private var appliedAt = Date.distantPast
    @ObservationIgnored private var lastPosition: Double = 0
    @ObservationIgnored private var lastCheck = Date()

    private var api: Api { AppModel.shared.api }
    private var player: AudioPlayer { AudioPlayer.shared }

    var members: [String] { (state?.members ?? []).map(\.name) }
    var isHost: Bool { state?.hostId != nil && state?.hostId == AppModel.shared.user?.id }
    /// En una sesión de otra persona el autoplay lo pone quien la empezó (si no, cada aparato pondría otra cosa).
    var isGuest: Bool { code != nil && !isHost }

    /// Al abrir la app: si esta persona ya estaba en una sesión, sigue en ella.
    func resume() async {
        guard code == nil, let r = try? await api.jams(), let mine = r.mine, mine.ended != true else { return }
        if mine.isVideo { await VerJuntos.shared.resume(mine); return }
        follow(mine)
    }

    func openSessions() async -> [Api.JamState] { ((try? await api.jams().open) ?? []).filter { !$0.isVideo } }

    func start() async {
        let songs = player.queue.filter(\.isAudio)
        let idx = player.current.flatMap { c in songs.firstIndex { $0.id == c.id } } ?? 0
        do {
            let s = try await api.jamStart(queue: songs.map(\.id), index: idx, position: player.position, playing: player.isPlaying)
            follow(s)
        } catch { self.error = "No se pudo empezar: \(error.localizedDescription)" }
    }

    func join(_ code: String) async {
        do {
            let s = try await api.jamJoin(code)
            // El código era de Ver juntos (una película): lo sigue el reproductor de video.
            if s.isVideo { VerJuntos.shared.joined(s); return }
            follow(s)
        } catch ApiError.notFound { self.error = "Esa sesión ya terminó." }
        catch { self.error = "No se pudo unir: \(error.localizedDescription)" }
    }

    func leave(all: Bool = false) async {
        guard let c = code else { return }
        stop()
        await api.jamLeave(c, all: all)
    }

    func add(_ ids: [String]) async {
        guard let c = code, let s = try? await api.jamAdd(c, ids: ids) else { return }
        apply(s)
    }

    private func stop() {
        listenTask?.cancel(); listenTask = nil
        watchTask?.cancel(); watchTask = nil
        code = nil
        state = nil
        version = -1
    }

    private func follow(_ s: Api.JamState) {
        let first = code != s.code
        code = s.code
        apply(s)
        guard first else { return }
        listenTask?.cancel()
        listenTask = Task { [weak self] in await self?.listen(s.code) }
        watchTask?.cancel()
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                self?.watchLocal()
            }
        }
    }

    /// Espera cambios de la sesión (el servidor contesta apenas alguien hace algo).
    private func listen(_ c: String) async {
        var misses = 0
        while !Task.isCancelled, code == c {
            do {
                let s = try await api.jamWait(c, version: version)
                misses = 0
                if s.ended == true { stop(); error = "Terminó la sesión de Escuchar juntos."; return }
                apply(s)
            } catch {
                misses += 1
                try? await Task.sleep(for: .seconds(min(10, 2 * misses)))
            }
        }
    }

    /// Pone este aparato igual que la sesión.
    private func apply(_ s: Api.JamState) {
        state = s
        version = s.version ?? version
        let lib = AppModel.shared.library
        guard let curId = s.current, let cur = lib.item(curId) else { return }
        appliedAt = Date()
        let items = (s.queue ?? []).compactMap { lib.item($0) }.filter(\.isAudio)
        let idx = items.firstIndex { $0.id == cur.id } ?? 0
        let pos = max(0, s.position ?? 0)
        if player.current?.id != cur.id {
            player.play(items.isEmpty ? [cur] : items, startAt: idx)
            Task {
                try? await Task.sleep(for: .milliseconds(700))
                appliedAt = Date()
                if pos > 1 { player.seek(to: pos + 0.7) }
                if s.playing == false { player.pause() }
            }
        } else {
            if !items.isEmpty { player.replaceQueue(items, currentIndex: idx) }
            if abs(player.position - pos) > 2 { player.seek(to: pos) }
            if s.playing == true && !player.isPlaying { player.resume() }
            if s.playing == false && player.isPlaying { player.pause() }
        }
        lastPosition = pos
        lastCheck = Date()
    }

    /// Cada segundo: si la persona hizo algo en este aparato (otra canción, pausa, adelantó), se manda a los demás.
    private func watchLocal() {
        guard let c = code, let s = state else { return }
        let now = Date()
        let elapsed = now.timeIntervalSince(lastCheck)
        let expected = lastPosition + (player.isPlaying ? elapsed : 0)
        lastCheck = now
        lastPosition = player.position
        guard now.timeIntervalSince(appliedAt) > 2, let cur = player.current, cur.isAudio else { return }
        let changed = cur.id != s.current || player.isPlaying != (s.playing ?? false) || abs(player.position - expected) > 3
        guard changed else { return }
        let songs = player.queue.filter(\.isAudio)
        let idx = songs.firstIndex { $0.id == cur.id } ?? 0
        appliedAt = now
        Task {
            if let r = try? await api.jamUpdate(c, queue: songs.map(\.id), index: idx, position: player.position, playing: player.isPlaying) {
                state = r
                version = r.version ?? version
            }
        }
    }
}
