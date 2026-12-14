import Foundation
import Observation

/// Ver juntos (como Teleparty o SharePlay): varias personas ven la misma película o el mismo episodio, cada una
/// en su pantalla y en su casa. Usa las mismas sesiones del servidor que Escuchar juntos (kind "video"):
/// cualquiera pausa, adelanta o pasa al siguiente episodio y a las demás les pasa lo mismo al instante.
@MainActor
@Observable
final class VerJuntos {
    static let shared = VerJuntos()

    private(set) var code: String?
    private(set) var state: Api.JamState?
    var error: String?

    @ObservationIgnored private weak var model: VideoModel?
    @ObservationIgnored private var version = -1
    @ObservationIgnored private var listenTask: Task<Void, Never>?
    @ObservationIgnored private var watchTask: Task<Void, Never>?
    @ObservationIgnored private var appliedAt = Date.distantPast
    @ObservationIgnored private var lastPosition: Double = 0
    @ObservationIgnored private var lastCheck = Date()

    private var api: Api { AppModel.shared.api }
    var isHost: Bool { state?.hostId != nil && state?.hostId == AppModel.shared.user?.id }
    var members: [Api.JamMember] { state?.members ?? [] }

    /// Sesiones de Ver juntos abiertas en la casa (para unirse con un toque).
    func openSessions() async -> [Api.JamState] { ((try? await api.jams().open) ?? []).filter(\.isVideo) }

    /// Al abrir la app: esta persona ya estaba viendo con otros.
    func resume(_ s: Api.JamState) async { follow(s) }

    /// Empieza Ver juntos con lo que se está viendo.
    func start(_ m: VideoModel) async {
        model = m
        do {
            let s = try await api.jamStart(queue: [m.item.id], index: 0, position: m.position, playing: m.isPlaying, kind: "video")
            follow(s)
        } catch { self.error = "No se pudo empezar: \(error.localizedDescription)" }
    }

    func join(_ code: String) async {
        do {
            let s = try await api.jamJoin(code)
            if !s.isVideo { await JamClient.shared.join(code); return } // era de música
            // Si la película no está en la biblioteca de esta persona (p. ej. perfil infantil), se dice en vez de no hacer nada.
            if let cur = s.current, AppModel.shared.library.item(cur) == nil {
                self.error = "Esa película o serie no está en su biblioteca de TicoVibes, así que no se puede abrir aquí."
                await api.jamLeave(s.code)
                return
            }
            joined(s)
        } catch ApiError.notFound { self.error = "Esa sesión ya terminó." }
        catch { self.error = "No se pudo unir: \(error.localizedDescription)" }
    }

    /// Ya unida (también desde Escuchar juntos con un código de video).
    func joined(_ s: Api.JamState) { follow(s) }

    func leave() async {
        guard let c = code else { return }
        stop()
        await api.jamLeave(c)
    }

    /// El reproductor de video se abrió: si hay sesión, se pone igual que ella.
    func attach(_ m: VideoModel) {
        model = m
        if let s = state { apply(s) }
    }

    /// Se cerró el reproductor: quien cierra la película sale de Ver juntos.
    func detach(_ m: VideoModel) {
        guard model === m else { return }
        model = nil
        if code != nil { Task { await leave() } }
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

    private func listen(_ c: String) async {
        var misses = 0
        while !Task.isCancelled, code == c {
            do {
                let s = try await api.jamWait(c, version: version)
                misses = 0
                if s.ended == true { stop(); error = "Terminó Ver juntos."; return }
                apply(s)
            } catch {
                misses += 1
                try? await Task.sleep(for: .seconds(min(10, 2 * misses)))
            }
        }
    }

    /// Pone este aparato igual que la sesión: la misma película, el mismo segundo, en pausa o corriendo.
    private func apply(_ s: Api.JamState) {
        state = s
        version = s.version ?? version
        guard let curId = s.current, let item = AppModel.shared.library.item(curId) else { return }
        appliedAt = Date()
        let pos = max(0, s.position ?? 0)
        lastPosition = pos
        lastCheck = Date()
        guard let m = model else {
            // Abre el reproductor; cuando arranque llama a attach() y se acomoda al segundo de los demás.
            if AppModel.shared.watching?.id != item.id {
                Task {
                    try? await Task.sleep(for: .milliseconds(1000))
                    AppModel.shared.watching = item
                }
            }
            return
        }
        m.follow(item: item, position: pos, playing: s.playing ?? true)
    }

    /// Cada segundo: si alguien hizo algo en este aparato (pausa, adelantó, otro episodio), se manda a los demás.
    private func watchLocal() {
        guard let c = code, let s = state, let m = model, !m.buffering else { return }
        let now = Date()
        let elapsed = now.timeIntervalSince(lastCheck)
        let expected = lastPosition + ((s.playing ?? false) ? elapsed : 0)
        lastCheck = now
        lastPosition = m.position
        guard now.timeIntervalSince(appliedAt) > 2.5 else { return }
        let changed = m.item.id != s.current || m.isPlaying != (s.playing ?? false) || abs(m.position - expected) > 4
        guard changed else { return }
        appliedAt = now
        let id = m.item.id, pos = m.position, playing = m.isPlaying
        Task {
            if let r = try? await api.jamUpdate(c, queue: [id], index: 0, position: pos, playing: playing) {
                state = r
                version = r.version ?? version
            }
        }
    }
}
