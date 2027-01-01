import AVFoundation
import Foundation
import Observation
import UIKit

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

    /// Cuántos segundos va este aparato adelante (+) o atrás (−) de la sesión; nil si no aplica. Sale en la hoja.
    private(set) var drift: Double?

    @ObservationIgnored private var version = -1
    @ObservationIgnored private var listenTask: Task<Void, Never>?
    @ObservationIgnored private var watchTask: Task<Void, Never>?
    /// Cuándo llegó `state`.
    @ObservationIgnored private var receivedAt = Date()
    /// Este aparato ya se puso igual que `state` (falso si la biblioteca no había cargado o no tiene la canción).
    @ObservationIgnored private var applied = false
    @ObservationIgnored private var fetching: Task<Void, Never>?
    @ObservationIgnored private var fetchAfter = Date.distantPast
    /// Mandando un cambio de este aparato: mientras contesta no se corrige ni se manda otro.
    @ObservationIgnored private var pushing = false
    @ObservationIgnored private var retryAt = Date.distantPast
    /// Lo último que quedó igual con la sesión: la fila y los saltos hechos a mano.
    @ObservationIgnored private var seenQueue: [String] = []
    @ObservationIgnored private var seenSeeks = 0
    @ObservationIgnored private var changeSince: Date?
    /// Cuánto dura de verdad la canción de la sesión (la biblioteca la tiene redondeada).
    @ObservationIgnored private var realDuration: (id: String, seconds: Double)?
    /// Reloj del server menos el de este aparato (ms), cuánto tardó esa medida y cuándo se hizo.
    @ObservationIgnored private var clock: (offset: Double, rtt: Double, at: Date)?
    /// Cuánto tarda este aparato en volver a sonar después de un salto (se aprende solo): se salta esa cantidad más adelante.
    @ObservationIgnored private var lead: Double = 0.1
    @ObservationIgnored private var learnLead = false
    @ObservationIgnored private var jumpedAt = Date.distantPast
    @ObservationIgnored private var jumps = 0
    @ObservationIgnored private var nudging = false
    /// Silencio que suena mientras la sesión está en pausa (ver keepAwake).
    @ObservationIgnored private var silence: AVAudioPlayer?
    @ObservationIgnored private var silentSince: Date?
    /// Una llamada u otra app tomó el audio: no se le quita.
    @ObservationIgnored private var interrupted = false

    private var api: Api { AppModel.shared.api }
    private var player: AudioPlayer { AudioPlayer.shared }

    private init() {
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            MainActor.assumeIsolated { self?.interrupted = raw == AVAudioSession.InterruptionType.began.rawValue }
        }
    }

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

    func openSessions() async -> [Api.JamState] {
        guard let open = try? await api.jams().open else { return [] }
        let music = open.filter { !$0.isVideo }
        if music.map(\.code) != friends.map(\.code) { friends = music }
        return music
    }

    /// Sesiones de música abiertas por amigos: con alguna sale el botón junto a la foto del perfil.
    private(set) var friends: [Api.JamState] = []
    /// La hoja del botón junto a la foto está abierta.
    var headerSheetOpen = false
    @ObservationIgnored private var friendsTask: Task<Void, Never>?

    /// Pregunta cada 20 s, solo con la app en pantalla. Si ya estaba andando no hace nada.
    func watchFriends() {
        guard friendsTask == nil else { return }
        friendsTask = Task { [weak self] in
            while !Task.isCancelled {
                if UIApplication.shared.applicationState == .active, !AppModel.shared.token.isEmpty { _ = await self?.openSessions() }
                try? await Task.sleep(for: .seconds(20))
            }
        }
    }
    func refreshFriends() { Task { _ = await openSessions() } }

    func start() async {
        await measureClock()
        let (ids, idx) = window()
        do {
            let s = try await api.jamStart(queue: ids, index: idx, position: player.preciseTime, playing: player.wantsToPlay, at: serverNow)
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
        receive(s)
    }

    private func stop() {
        listenTask?.cancel(); listenTask = nil
        watchTask?.cancel(); watchTask = nil
        code = nil
        state = nil
        version = -1
        applied = false
        pushing = false
        drift = nil
        nudging = false
        player.setSyncRate(1)
        keepAwake()
    }

    private func follow(_ s: Api.JamState) {
        let first = code != s.code
        code = s.code
        if first { applied = false; jumps = 0; seenSeeks = player.userSeeks }
        receive(s)
        guard first else { return }
        listenTask?.cancel()
        listenTask = Task { [weak self] in await self?.listen(s.code) }
        watchTask?.cancel()
        watchTask = Task { [weak self] in
            await self?.measureClock()
            while !Task.isCancelled {
                guard let self else { return }
                if Date().timeIntervalSince(self.clock?.at ?? .distantPast) > 60 { Task { await self.measureClock() } }
                self.tick()
                try? await Task.sleep(for: .milliseconds(500))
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
                guard code == c else { return }
                receive(s)
            } catch {
                misses += 1
                try? await Task.sleep(for: .seconds(min(10, 2 * misses)))
            }
        }
    }

    // MARK: Reloj común

    /// Hora del server ahora (ms), o nil si no se ha podido medir.
    private var serverNow: Double? { clock.map { Date().timeIntervalSince1970 * 1000 + $0.offset } }

    /// Seis idas y vueltas y se queda con la más rápida (la más exacta). Una medida mala (red ocupada) no reemplaza a una buena reciente.
    private func measureClock() async {
        var best: (offset: Double, rtt: Double)?
        for _ in 0..<6 {
            if let m = await api.serverClock(), best == nil || m.rtt < best!.rtt { best = m }
            try? await Task.sleep(for: .milliseconds(80))
        }
        guard let best else { return }
        if let old = clock, best.rtt > old.rtt * 1.5, Date().timeIntervalSince(old.at) < 300 { return }
        clock = (best.offset, best.rtt, Date())
    }

    /// Por dónde va la sesión en este instante.
    private func sessionNow(_ s: Api.JamState) -> Double {
        let pos = s.position ?? 0
        guard s.playing == true else { return pos }
        if let now = serverNow, let at = s.serverTime { return pos + (now - at) / 1000 }
        return pos + Date().timeIntervalSince(receivedAt)
    }

    // MARK: Lo que llega de la sesión

    private func receive(_ s: Api.JamState) {
        let news = s.version != version || state == nil
        state = s
        version = s.version ?? version
        receivedAt = Date()
        // Mientras se manda un cambio de aquí, lo que llegue se mira al terminar (push).
        if pushing { return }
        if news || !applied { applied = put(s) }
    }

    private func fetch(_ ids: [String]) {
        guard fetching == nil, Date() >= fetchAfter else { return }
        fetching = Task {
            do { try await AppModel.shared.resolve(ids) } catch { fetchAfter = Date().addingTimeInterval(3) }
            fetching = nil
        }
    }

    /// Pone este aparato igual que la sesión: la misma fila, canción y segundo, sonando o en pausa.
    private func put(_ s: Api.JamState) -> Bool {
        let lib = AppModel.shared.library
        // Con el arranque liviano las canciones de la sesión se piden por id. Hasta tenerlas todas no se toca la fila:
        // una fila a medias se mandaría después a los demás. tick() vuelve a intentar.
        let missing = lib.unresolved([s.current].compactMap { $0 } + (s.queue ?? []))
        if !missing.isEmpty { fetch(missing); return false }
        guard let curId = s.current, let cur = lib.item(curId) else { return false }
        let ids = s.queue ?? []
        var items = ids.compactMap { lib.item($0) }.filter(\.isAudio)
        if items.isEmpty { items = [cur] }
        let idx = items.count == ids.count && items.indices.contains(s.index ?? -1) && items[s.index ?? 0].id == cur.id
            ? s.index ?? 0 : items.firstIndex { $0.id == cur.id } ?? 0
        let playing = s.playing ?? false
        let pos = max(0, sessionNow(s))
        changeSince = nil
        if player.current?.id != cur.id {
            // Otro aparato ya pasó a la siguiente, que aquí está cargada: entra al instante.
            if playing, pos < 3, player.wantsToPlay, player.upcomingItem?.id == cur.id { player.next() }
            if player.current?.id != cur.id {
                player.playSynced(items, startAt: idx, position: pos + (playing ? lead : 0), playing: playing)
                jumpedAt = Date()
                learnLead = playing
            }
            seenSeeks = player.userSeeks
        }
        player.replaceQueue(items, currentIndex: idx)
        if playing, !player.wantsToPlay { player.resume() }
        if !playing {
            if player.wantsToPlay || player.isPlaying { player.pause() }
            if abs(player.preciseTime - pos) > 0.1 { player.syncSeek(to: pos) }
        }
        seenQueue = queueIds()
        keepAwake()
        return true
    }

    // MARK: Con el teléfono bloqueado

    /// Con la música en pausa y el teléfono bloqueado, iOS duerme la app en segundos y ya no se entera cuando otra
    /// persona vuelve a poner la música (sonaba solo al desbloquear). Mientras la sesión está en pausa suena un
    /// silencio, así la app sigue despierta y arranca con los demás. A los 30 minutos se deja dormir, por la batería.
    private func keepAwake() {
        guard code != nil, !(player.wantsToPlay && player.isPlaying), !player.isRadio else {
            if player.isPlaying { interrupted = false }
            silence?.pause()
            silentSince = nil
            return
        }
        let since = silentSince ?? Date()
        silentSince = since
        guard !interrupted, AppModel.shared.watching == nil, Date().timeIntervalSince(since) < 30 * 60 else { silence?.pause(); return }
        if silence == nil {
            silence = try? AVAudioPlayer(data: Self.silentWav)
            silence?.numberOfLoops = -1
        }
        if silence?.isPlaying == false { silence?.play() }
    }

    /// Un segundo de silencio (WAV, 8 kHz, 16 bits, un canal).
    private static let silentWav: Data = {
        let bytes: UInt32 = 16000
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + bytes)
        d.append(contentsOf: Array("WAVEfmt ".utf8)); u32(16); u16(1); u16(1); u32(8000); u32(16000); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(bytes)
        d.append(Data(count: Int(bytes)))
        return d
    }()

    // MARK: Vigilar y corregir, dos veces por segundo

    private func queueIds() -> [String] { player.queue.filter(\.isAudio).map(\.id) }

    /// La fila alrededor de la que suena (el server guarda hasta 500).
    private func window() -> ([String], Int) {
        let songs = player.queue.enumerated().filter { $0.element.isAudio }
        let i = songs.firstIndex { $0.offset == player.index } ?? 0
        let from = max(0, i - 50)
        return (songs[from..<min(songs.count, from + 500)].map(\.element.id), i - from)
    }

    private func tick() {
        keepAwake()
        guard let s = state, !pushing else { return }
        guard applied else { applied = put(s); return }
        guard let cur = player.current, cur.isAudio else { drift = nil; return } // radio, podcast: aparte
        let otherSong = cur.id != s.current
        if !otherSong, !player.isBuffering, player.duration > 0 { realDuration = (cur.id, player.duration) }
        let seeked = player.userSeeks != seenSeeks
        let playing = player.wantsToPlay
        let toggled = playing != (s.playing ?? false)
        let otherQueue = queueIds() != seenQueue
        guard otherSong || seeked || toggled || otherQueue else { changeSince = nil; correct(s); return }

        let now = Date()
        guard now >= retryAt else { return }
        // Mucho rato sin saber de la sesión (la app estuvo dormida): primero se pregunta cómo va, para no mandar algo viejo.
        if now.timeIntervalSince(receivedAt) > 40 { catchUp(); return }
        // La canción terminó sola y siguió la próxima: arranca justo donde terminó la anterior, igual para todos.
        if otherSong, !seeked, !toggled, playing, let ids = s.queue, !ids.isEmpty,
           let old = realDuration, old.id == s.current {
            let next = ((s.index ?? 0) + 1) % ids.count
            let over = sessionNow(s) - old.seconds
            if ids[next] == cur.id, over > -3, over < 4 {
                push(queue: nil, index: next, position: max(0, over), playing: true)
                return
            }
        }
        // Otra canción o un salto a mano: se manda cuando ya suena, para que nadie pierda el principio mientras carga.
        if changeSince == nil { changeSince = now }
        if otherSong || seeked, playing, player.seeking || player.isBuffering, now.timeIntervalSince(changeSince ?? now) < 4 { return }
        let (ids, idx) = window()
        let sendQueue = otherSong || otherQueue
        push(queue: sendQueue ? ids : nil, index: sendQueue ? idx : nil,
             position: otherSong || seeked || toggled ? player.preciseTime : max(0, sessionNow(s)), playing: playing)
    }

    private func catchUp() {
        guard let c = code else { return }
        pushing = true
        Task {
            let r = try? await api.jamNow(c)
            guard code == c else { return }
            pushing = false
            guard let r else { retryAt = Date().addingTimeInterval(2); return }
            if r.ended == true { stop(); error = "Terminó la sesión de Escuchar juntos."; return }
            receive(r)
        }
    }

    /// Manda a los demás lo que la persona hizo aquí.
    private func push(queue: [String]?, index: Int?, position: Double, playing: Bool) {
        guard let c = code else { return }
        let base = version, oldSeeks = seenSeeks, oldQueue = seenQueue
        let at = serverNow
        pushing = true
        changeSince = nil
        seenSeeks = player.userSeeks
        seenQueue = queueIds()
        Task {
            let r = try? await api.jamMusic(c, queue: queue, index: index, position: position, playing: playing, at: at)
            guard code == c else { return }
            pushing = false
            guard let r else {
                seenSeeks = oldSeeks; seenQueue = oldQueue
                retryAt = Date().addingTimeInterval(1)
                return
            }
            if (r.version ?? 0) >= version { state = r; version = r.version ?? version; receivedAt = Date() }
            // Alguien más cambió algo al mismo tiempo: se toma como quedó.
            if version > base + 1, let s = state { applied = put(s) }
        }
    }

    /// Compara el segundo de este aparato con el de la sesión y lo acomoda, sin mover a los demás:
    /// poca diferencia, un poquito más rápido o más lento (no se nota); más de medio segundo, un salto.
    private func correct(_ s: Api.JamState) {
        guard s.playing == true, Aparatos.shared.group == nil else {
            drift = nil; nudging = false
            if Aparatos.shared.group == nil { player.setSyncRate(1) }
            return
        }
        guard player.isPlaying, !player.seeking, !player.isBuffering else { return }
        // Retraso de la salida (parlante Bluetooth, AirPlay) más el ajuste a mano de Mis aparatos, igual que en los grupos.
        let target = sessionNow(s) + AVAudioSession.sharedInstance().outputLatency + Aparatos.shared.delayMs / 1000
        // Ya se acaba: la siguiente entra sola.
        if player.duration > 0, target > player.duration - 1 { player.setSyncRate(1); nudging = false; return }
        let d = player.preciseTime - target
        let shown = (d * 10).rounded() / 10
        if drift != shown { drift = shown }
        let now = Date()
        if learnLead { learnLead = false; if abs(d) < 5 { lead = min(3, max(0, lead - d)) } }
        if abs(d) > 0.5, now.timeIntervalSince(jumpedAt) > min(30, 2 * pow(2, Double(jumps))) {
            // Con mala red cada salto cuesta otra carga: si no queda bien, se espera cada vez más antes del siguiente.
            jumpedAt = now
            jumps += 1
            learnLead = true
            nudging = false
            player.setSyncRate(1)
            player.syncSeek(to: max(0, target + lead))
            return
        }
        if abs(d) < 0.15 { jumps = 0 }
        if abs(d) > 0.06 { nudging = true } else if abs(d) < 0.02 { nudging = false }
        let step: Float = abs(d) > 0.2 ? 0.05 : 0.02
        player.setSyncRate(nudging ? (d < 0 ? 1 + step : 1 - step) : 1)
    }
}
