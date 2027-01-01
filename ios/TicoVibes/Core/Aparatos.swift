import AVFoundation
import Foundation
import Observation

/// Mis aparatos (como Spotify Connect) y sonido sincronizado en varios cuartos.
///
/// Este iPhone se reporta al servidor cada pocos segundos con lo que suena y escucha órdenes por la misma conexión
/// en vivo que usan Siri y Alexa (/api/remote/events). Desde otro aparato se ve «Sonando en iPhone», se controla y se
/// pasa la música de uno a otro. En un grupo (varios cuartos) todos tocan la misma canción a la vez: el servidor da
/// la hora y un «ancla» (a tal hora del server la canción va por tal segundo) y cada aparato se corrige solo.
/// Lo mismo hace la app de Android (Aparatos.kt) y la web (musica-extra.js).
@MainActor
@Observable
final class Aparatos {
    static let shared = Aparatos()

    /// Id fijo de este aparato (se guarda la primera vez).
    let myId: String = {
        if let id = UserDefaults.standard.string(forKey: "aparatoId") { return id }
        let chars = Array("abcdefghijklmnopqrstuvwxyz0123456789")
        let id = "ios-" + String((0..<12).map { _ in chars.randomElement()! })
        UserDefaults.standard.set(id, forKey: "aparatoId")
        return id
    }()

    private(set) var devices: [Api.Aparato] = []
    private(set) var groups: [Api.Grupo] = []
    /// El grupo que sigue este aparato (nil = suena por su cuenta).
    private(set) var group: Api.Grupo?
    /// Retraso manual de este aparato (para parlantes Bluetooth), en ms.
    private(set) var delayMs: Double = 0
    var error: String?

    @ObservationIgnored private var listenTask: Task<Void, Never>?
    @ObservationIgnored private var beatTask: Task<Void, Never>?
    @ObservationIgnored private var syncTask: Task<Void, Never>?
    @ObservationIgnored private var pendingPlayTask: Task<Void, Never>?
    @ObservationIgnored private var pendingGroupTask: Task<Void, Never>?
    @ObservationIgnored private var awaitingGroupQueue = false
    @ObservationIgnored private var groupSequence = 0
    @ObservationIgnored private var sessionEpoch = 0
    /// Diferencia entre el reloj del server y el de este aparato (ms) y cuándo se midió.
    @ObservationIgnored private var clockOffset: Double = 0
    @ObservationIgnored private var clockAt = Date.distantPast
    /// Cuándo este código movió el reproductor (para no confundirlo con algo que hizo la persona).
    @ObservationIgnored private var ownActionAt = Date.distantPast
    @ObservationIgnored private var lastSeen: (id: String?, playing: Bool, position: Double, at: Date) = (nil, false, 0, Date())

    private var api: Api { AppModel.shared.api }
    private var player: AudioPlayer { AudioPlayer.shared }
    var name: String { AppModel.shared.deviceName }

    /// Otro aparato mío donde está sonando música ahora.
    var playingElsewhere: Api.Aparato? {
        devices.first { $0.id != myId && $0.state?.playing == true && $0.state?.id != nil }
    }

    /// Arranca la conexión en vivo y los reportes (se llama al abrir la app; si ya estaba andando no hace nada).
    func start() {
        guard listenTask == nil, !AppModel.shared.token.isEmpty else { return }
        listenTask = Task { [weak self] in await self?.listen() }
        beatTask = Task { [weak self] in
            while !Task.isCancelled {
                // Reporte y, de paso, la lista (para la barra «Sonando en …»).
                await self?.refresh()
                let playing = self?.player.isPlaying ?? false
                try? await Task.sleep(for: .seconds(playing ? 5 : 15))
            }
        }
    }

    func stop() {
        sessionEpoch &+= 1
        groupSequence &+= 1
        listenTask?.cancel(); listenTask = nil
        beatTask?.cancel(); beatTask = nil
        syncTask?.cancel(); syncTask = nil
        pendingPlayTask?.cancel(); pendingPlayTask = nil
        pendingGroupTask?.cancel(); pendingGroupTask = nil
        awaitingGroupQueue = false
        group = nil
        devices = []
        groups = []
        player.groupEnded = nil
        player.setSyncRate(1)
    }

    // MARK: Reportes y órdenes

    private func stateBody() -> [String: Any] {
        var st: [String: Any] = ["playing": player.isPlaying, "volume": player.appVolume]
        if let cur = player.current, cur.isAudio {
            let songs = player.queue.filter(\.isAudio)
            st["id"] = cur.id
            st["title"] = cur.title
            st["artist"] = cur.songArtist
            st["position"] = player.position
            st["duration"] = player.duration
            st["queue"] = songs.prefix(200).map(\.id)
            st["index"] = songs.firstIndex { $0.id == cur.id } ?? 0
        } else {
            st["playing"] = false
        }
        if let g = group { st["group"] = g.id }
        return st
    }

    func heartbeat() async {
        guard !AppModel.shared.token.isEmpty else { return }
        let epoch = sessionEpoch, client = api
        let body: [String: Any] = ["id": myId, "name": name, "kind": "iphone", "state": stateBody()]
        guard let r = try? await client.reportDevice(body), epoch == sessionEpoch else { return }
        delayMs = r.delayMs ?? 0
        for o in r.orders { handle(o) }
    }

    /// Lista de mis aparatos y grupos (para la hoja de Mis aparatos).
    func refresh() async {
        let epoch = sessionEpoch
        await heartbeat()
        guard epoch == sessionEpoch else { return }
        do {
            let r = try await api.aparatos(me: myId)
            guard epoch == sessionEpoch else { return }
            devices = r.devices
            groups = r.groups
            error = nil
        } catch ApiError.offline { /* sin conexión: se intenta en el próximo reporte */ }
        catch { if epoch == sessionEpoch { self.error = "No se pudo ver tus aparatos: \(error.localizedDescription)" } }
    }

    /// Conexión en vivo: llegan las órdenes al instante. Si se corta, se vuelve a conectar.
    private func listen() async {
        let epoch = sessionEpoch
        var misses = 0
        while !Task.isCancelled && epoch == sessionEpoch {
            if AppModel.shared.token.isEmpty { try? await Task.sleep(for: .seconds(10)); continue }
            do {
                let req = api.eventsRequest(aparato: myId, name: name, kind: "iphone")
                let (bytes, resp) = try await URLSession.shared.bytes(for: req)
                guard epoch == sessionEpoch, !Task.isCancelled else { return }
                guard (resp as? HTTPURLResponse)?.statusCode == 200 else { throw ApiError.server(0, nil) }
                misses = 0
                for try await line in bytes.lines {
                    guard epoch == sessionEpoch, !Task.isCancelled else { return }
                    guard line.hasPrefix("data:") else { continue }
                    let json = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                    if let o = try? JSONDecoder().decode(Api.Orden.self, from: Data(json.utf8)) { handle(o) }
                }
            } catch {}
            misses += 1
            try? await Task.sleep(for: .seconds(min(30, 2 * misses)))
        }
    }

    private func items(_ ids: [String]) -> [MediaItem] {
        let lib = AppModel.shared.library
        return ids.compactMap { lib.item($0) }.filter(\.isAudio)
    }

    private func resolve(_ ids: [String], client: Api, epoch: Int, token: String) async throws -> [MediaItem]? {
        let rows = try await client.catalogDetails(ids)
        try Task.checkCancellation()
        guard epoch == sessionEpoch, AppModel.shared.token == token else { return nil }
        return rows.filter(\.isAudio)
    }

    /// Lo que manda otro aparato (o el grupo).
    func handle(_ o: Api.Orden) {
        switch o.action {
        case "play":
            guard let id = o.id ?? o.item else { return }
            let ids = (o.queue?.isEmpty == false ? o.queue! : [id])
            let playRows: ([MediaItem]) -> Void = { [self] list in
                guard let idx = list.firstIndex(where: { $0.id == id }) else { return }
                if group != nil { leaveGroupLocally() }
                if let v = o.volume { player.setAppVolume(v) }
                ownActionAt = Date()
                player.play(list, startAt: idx)
                if let t = o.t, t > 1 {
                    let epoch = sessionEpoch
                    Task { [weak self] in
                        try? await Task.sleep(for: .milliseconds(600))
                        guard let self, epoch == self.sessionEpoch else { return }
                        self.player.seek(to: t + 0.6)
                    }
                }
            }
            pendingPlayTask?.cancel()
            let cached = items(ids)
            if cached.count == ids.count { playRows(cached) }
            else {
                let client = api, epoch = sessionEpoch, token = AppModel.shared.token
                pendingPlayTask = Task { [weak self] in
                    guard let self else { return }
                    do { if let rows = try await self.resolve(ids, client: client, epoch: epoch, token: token) { playRows(rows) } }
                    catch is CancellationError { }
                    catch { if epoch == self.sessionEpoch { self.error = error.localizedDescription } }
                }
            }
        case "pause", "resume", "next", "previous":
            if o.action == "pause" { pendingPlayTask?.cancel(); pendingPlayTask = nil }
            if let g = group { Task { _ = try? await api.groupCommand(g.id, ["action": o.action]) }; return }
            ownActionAt = Date()
            switch o.action {
            case "pause": player.pause()
            case "resume": player.resume()
            case "next": player.next()
            default: player.previous()
            }
        case "seek":
            if let g = group { Task { _ = try? await api.groupCommand(g.id, ["action": "seek", "t": o.t ?? 0]) }; return }
            player.seek(to: o.t ?? 0)
        case "volume":
            if let v = o.v { player.setAppVolume(v) }
        case "jump":
            if let i = o.index {
                if let g = group { Task { _ = try? await api.groupCommand(g.id, ["action": "jump", "index": i]) }; return }
                let songs = player.queue
                if songs.indices.contains(i) { player.jump(to: i) }
            }
        case "add":
            let ids = o.ids ?? []
            let cached = items(ids)
            let addRows: ([MediaItem]) -> Void = { [self] list in
                if o.next == true { player.playNext(list) } else { player.addToQueue(list) }
            }
            if cached.count == ids.count, pendingPlayTask == nil { addRows(cached) }
            else {
                let client = api, epoch = sessionEpoch, token = AppModel.shared.token, before = pendingPlayTask
                Task { [weak self] in
                    guard let self else { return }
                    await before?.value
                    do { if let rows = try await self.resolve(ids, client: client, epoch: epoch, token: token) { addRows(rows) } }
                    catch is CancellationError { }
                    catch { if epoch == self.sessionEpoch { self.error = error.localizedDescription } }
                }
            }
        case "stop":
            pendingPlayTask?.cancel(); pendingPlayTask = nil
            if group != nil { leaveGroupLocally() }
            ownActionAt = Date()
            player.pause()
        case "grupo":
            pendingPlayTask?.cancel(); pendingPlayTask = nil
            if let g = o.group, g.members.contains(where: { $0.id == myId }) { follow(g) }
            else if o.left == nil || o.left == group?.id { leaveGroupLocally() }
            Task { await refresh() }
        default:
            break
        }
        Task { await heartbeat() }
    }

    // MARK: Controlar otro aparato

    func command(_ device: Api.Aparato, _ body: [String: Any]) async {
        var b = body
        b["from"] = name
        do { try await api.deviceCommand(device.id, b) } catch { self.error = error.localizedDescription }
        try? await Task.sleep(for: .milliseconds(400))
        await refresh()
    }

    /// Pasa la música de un aparato a otro (con la fila y el segundo).
    func transfer(from: String, to: String) async {
        if from == myId { await heartbeat() }
        do { try await api.transfer(from: from, to: to) } catch { self.error = error.localizedDescription }
        try? await Task.sleep(for: .milliseconds(800))
        await refresh()
    }

    func setDelay(_ ms: Int) async {
        delayMs = Double(ms)
        try? await api.setDelay(myId, ms: ms)
    }

    // MARK: Grupos

    func createGroup(name: String, members: [String]) async {
        do { _ = try await api.createGroup(name: name, members: members) } catch { self.error = error.localizedDescription }
        await refresh()
    }

    func deleteGroup(_ g: Api.Grupo) async {
        try? await api.deleteGroup(g.id)
        if group?.id == g.id { leaveGroupLocally() }
        await refresh()
    }

    /// Pone en el grupo lo que suena en este aparato (o sigue con lo que el grupo tenía).
    func playHere(on g: Api.Grupo) async {
        let songs = player.queue.filter(\.isAudio)
        var body: [String: Any] = ["action": "resume"]
        if let cur = player.current, cur.isAudio {
            body = ["action": "load", "queue": songs.map(\.id), "index": songs.firstIndex { $0.id == cur.id } ?? 0, "t": player.position]
        }
        do { follow(try await api.groupCommand(g.id, body)) } catch { self.error = error.localizedDescription }
    }

    func groupAction(_ g: Api.Grupo, _ action: String) async {
        do { let r = try await api.groupCommand(g.id, ["action": action]); if group?.id == r.id { follow(r) } } catch { self.error = error.localizedDescription }
    }

    // MARK: Sincronizado

    /// Hora del server ahora (ms), con la diferencia medida.
    private var serverNow: Double { Date().timeIntervalSince1970 * 1000 + clockOffset }

    /// Mide la diferencia con el reloj del server: 6 idas y vueltas, se queda con la más rápida (la más exacta).
    private func measureClock() async {
        var best: (offset: Double, rtt: Double)?
        for _ in 0..<6 {
            if let m = await api.serverClock(), best == nil || m.rtt < best!.rtt { best = m }
            try? await Task.sleep(for: .milliseconds(80))
        }
        if let best { clockOffset = best.offset; clockAt = Date() }
    }

    private func follow(_ g: Api.Grupo) {
        let first = group?.id != g.id
        let sameQueue = group?.id == g.id && group?.current == g.current && group?.queue == g.queue
        group = g
        if !sameQueue {
            groupSequence &+= 1
            pendingGroupTask?.cancel(); pendingGroupTask = nil
        }
        player.groupEnded = { [weak self] in
            guard let self, let g = self.group else { return }
            Task { _ = try? await self.api.groupCommand(g.id, ["action": "ended", "index": g.index]) }
        }
        if let cur = g.current {
            let loadRows: ([MediaItem]) -> Void = { [self] list in
                guard group?.id == g.id, group?.current == cur, group?.queue == g.queue,
                      let idx = list.firstIndex(where: { $0.id == cur }) else { return }
                if player.current?.id != cur {
                    ownActionAt = Date()
                    player.play(list, startAt: idx)
                    player.pause()
                } else { player.replaceQueue(list, currentIndex: idx) }
                awaitingGroupQueue = false
                lastSeen = (player.current?.id, g.playing, player.position, Date())
            }
            let cached = items(g.queue)
            awaitingGroupQueue = cached.count != g.queue.count || !cached.contains(where: { $0.id == cur })
            if !awaitingGroupQueue { loadRows(cached) }
            else if pendingGroupTask == nil {
                let client = api, epoch = sessionEpoch, token = AppModel.shared.token, sequence = groupSequence
                pendingGroupTask = Task { [weak self] in
                    guard let self else { return }
                    defer { if sequence == self.groupSequence { self.pendingGroupTask = nil } }
                    do { if let rows = try await self.resolve(g.queue, client: client, epoch: epoch, token: token) { loadRows(rows) } }
                    catch is CancellationError { }
                    catch { if epoch == self.sessionEpoch { self.error = error.localizedDescription } }
                }
            }
        } else { awaitingGroupQueue = false }
        lastSeen = (player.current?.id, g.playing, player.position, Date())
        guard first || syncTask == nil else { return }
        syncTask?.cancel()
        syncTask = Task { [weak self] in
            await self?.measureClock()
            while !Task.isCancelled {
                guard let self, self.group != nil else { return }
                if Date().timeIntervalSince(self.clockAt) > 60 { await self.measureClock() }
                self.correct()
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
    }

    func leaveGroupLocally() {
        groupSequence &+= 1
        pendingGroupTask?.cancel(); pendingGroupTask = nil
        awaitingGroupQueue = false
        syncTask?.cancel(); syncTask = nil
        group = nil
        player.groupEnded = nil
        player.setSyncRate(1)
    }

    /// Cada medio segundo: dónde debería ir la canción según el ancla del grupo y corrige.
    /// Más de medio segundo de diferencia: salto; menos: un poquito más rápido o más lento hasta alcanzar.
    private func correct() {
        guard !awaitingGroupQueue else { return }
        guard let g = group else { return }
        let mine = player.current?.id
        // Algo que hizo la persona en este aparato se manda a todo el grupo.
        if Date().timeIntervalSince(ownActionAt) > 2.5 {
            if let local = detectLocal(g) { ownActionAt = Date(); Task { if let r = try? await self.api.groupCommand(g.id, local) { self.follow(r) } }; return }
        }
        guard let cur = g.current, mine == cur else { return }
        if !g.playing {
            if player.isPlaying { ownActionAt = Date(); player.pause() }
            return
        }
        // Retraso de la salida (Bluetooth/AirPlay, lo da iOS) más el ajuste manual: este aparato va un poco adelante.
        let latency = AVAudioSession.sharedInstance().outputLatency
        let target = g.anchor.pos + (serverNow - g.anchor.at) / 1000 + delayMs / 1000 + latency
        if target < 0 {
            if player.isPlaying { ownActionAt = Date(); player.pause() }
            return
        }
        if !player.isPlaying {
            ownActionAt = Date()
            player.syncSeek(to: target + 0.15)
            player.resume()
            return
        }
        let diff = player.preciseTime - target
        if abs(diff) > 0.5 { ownActionAt = Date(); player.syncSeek(to: target + 0.05); player.setSyncRate(1) }
        else if abs(diff) > 0.02 { player.setSyncRate(Float(1 - diff / 2)) }
        else { player.setSyncRate(1) }
    }

    /// ¿La persona pausó, siguió, cambió de canción o adelantó aquí? Devuelve la orden para el grupo.
    private func detectLocal(_ g: Api.Grupo) -> [String: Any]? {
        defer { lastSeen = (player.current?.id, player.isPlaying, player.position, Date()) }
        guard let cur = player.current, cur.isAudio else { return nil }
        if cur.id != g.current {
            if g.queue.indices.contains(g.index + 1), g.queue[g.index + 1] == cur.id { return ["action": "next"] }
            if g.index > 0, g.queue[g.index - 1] == cur.id { return ["action": "previous"] }
            let songs = player.queue.filter(\.isAudio)
            return ["action": "load", "queue": songs.map(\.id), "index": songs.firstIndex { $0.id == cur.id } ?? 0, "t": player.position]
        }
        if g.playing && !player.isPlaying && lastSeen.playing == false && lastSeen.id == cur.id { return ["action": "pause"] }
        if !g.playing && player.isPlaying { return ["action": "resume"] }
        let expected = lastSeen.position + (player.isPlaying ? Date().timeIntervalSince(lastSeen.at) : 0)
        if lastSeen.id == cur.id, abs(player.position - expected) > 4 { return ["action": "seek", "t": player.position] }
        return nil
    }
}
