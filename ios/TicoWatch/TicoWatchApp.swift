import AVFoundation
import CryptoKit
import MediaPlayer
import Network
import SwiftUI
import WatchConnectivity
import WatchKit

/// TicoVibes en el Apple Watch:
/// - Música sola en el reloj (sin el iPhone cerca): por Wi-Fi o LTE suena directo del servidor, y lo descargado
///   suena sin internet. Se oye por audífonos o parlantes Bluetooth (watchOS lo pide así para música).
/// - Control del iPhone: canción, carátula, play/pausa, siguiente y volumen con la corona.
@main
struct TicoWatchApp: App {
    var body: some Scene {
        WindowGroup { RootView() }
    }
}

enum WatchTab: Hashable { case library, player, phone }

/// Al tocar una canción se pasa solo a la pantalla de lo que suena (sin bajar por toda la biblioteca).
@MainActor
@Observable
final class WatchNav {
    static let shared = WatchNav()
    var tab: WatchTab = .library
}

struct RootView: View {
    @State private var nav = WatchNav.shared
    var body: some View {
        TabView(selection: $nav.tab) {
            NavigationStack { WatchLibraryView() }.id(PhoneLink.shared.token).tag(WatchTab.library)
            WatchPlayerView().tag(WatchTab.player)
            PhoneRemoteView().tag(WatchTab.phone)
        }
        .tabViewStyle(.verticalPage)
    }
}

// MARK: - Datos que manda el iPhone

@MainActor
@Observable
final class PhoneLink: NSObject, WCSessionDelegate {
    static let shared = PhoneLink()
    // Lo que suena en el iPhone (control remoto).
    var title = ""
    var artist = ""
    var playing = false
    var art: UIImage?
    var reachable = false
    // Para sonar solo: servidor, sesión y lo que se puede poner.
    private var session: WatchSession
    var catalog: WCatalog? { session.catalog }
    private(set) var loaded = false
    private(set) var servers: [String] = UserDefaults.standard.stringArray(forKey: "servers") ?? []
    private(set) var token: String = UserDefaults.standard.string(forKey: "token") ?? ""
    @ObservationIgnored private var artData: Data?
    /// Llegó antes de terminar de leer la copia guardada.
    @ObservationIgnored private var early: (catalog: WCatalog, data: Data)?

    nonisolated private static var catalogURL: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("catalogo.json")
    }

    /// De quién es lo que se muestra: la huella de la sesión (nunca la sesión misma).
    var scope: String? { session.scope }
    nonisolated private static func scope(_ token: String) -> String? {
        guard !token.isEmpty else { return nil }
        return SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    override init() {
        session = WatchSession(scope: Self.scope(UserDefaults.standard.string(forKey: "token") ?? ""))
        super.init()
        // La copia guardada se lee fuera de la pantalla: la app abre al instante.
        Task.detached(priority: .userInitiated) {
            let c = (try? Data(contentsOf: Self.catalogURL)).flatMap { try? JSONDecoder().decode(WCatalog.self, from: $0) }
            await MainActor.run { self.restore(c) }
        }
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    private func restore(_ saved: WCatalog?) {
        if let saved {
            // Una copia de la versión anterior trae las canciones enteras: de ahí salen los nombres de lo descargado.
            WatchDownloads.shared.learn(saved)
            if !session.restore(saved), session.catalog == nil { try? FileManager.default.removeItem(at: Self.catalogURL) }
        }
        loaded = true
        if let e = early { early = nil; acceptCatalog(e.catalog, data: e.data) }
    }

    func send(_ command: String) {
        let s = WCSession.default
        // Sin el iPhone a mano no se guarda la orden para después: si no, al volver haría play/pausa de golpe.
        guard s.activationState == .activated, s.isReachable else { reachable = false; return }
        if command == "toggle" { playing.toggle() } // se ve al instante; el iPhone confirma
        s.sendMessage(["command": command], replyHandler: nil, errorHandler: nil)
    }

    private func apply(_ c: [String: Any]) {
        let t = c["title"] as? String ?? ""
        if t != title { title = t; art = nil; artData = nil }
        let a = c["artist"] as? String ?? ""
        if a != artist { artist = a }
        let p = c["playing"] as? Bool ?? false
        if p != playing { playing = p }
        if let data = c["art"] as? Data {
            // La carátula solo se vuelve a armar si cambió (antes se decodificaba en cada aviso del iPhone).
            if data != artData { artData = data; art = UIImage(data: data) }
        } else if title.isEmpty, art != nil { art = nil; artData = nil }
        if let s = c["servers"] as? [String], !s.isEmpty, s != servers {
            servers = s
            UserDefaults.standard.set(s, forKey: "servers")
            WatchServer.shared.forget()
        }
        if let t = c["token"] as? String, t != token {
            token = t
            UserDefaults.standard.set(t, forKey: "token")
            let ready = session.change(to: Self.scope(t))
            // Mientras se lee la copia guardada no se borra: restore() decide al terminar.
            if loaded { try? FileManager.default.removeItem(at: Self.catalogURL) }
            WatchServer.shared.forget()
            WatchPlayer.shared.resetSession()
            if let ready, let catalog { save(catalog, data: ready) }
        }
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        let ctx = session.receivedApplicationContext
        let r = session.isReachable
        Task { @MainActor in self.reachable = r; self.apply(ctx) }
    }
    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor in self.apply(applicationContext) }
    }
    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        let r = session.isReachable
        Task { @MainActor in self.reachable = r }
    }
    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        // El archivo se borra al volver de este método: se lee aquí (fuera de la pantalla) y se guarda.
        guard let data = try? Data(contentsOf: file.fileURL),
              let c = try? JSONDecoder().decode(WCatalog.self, from: data) else { return }
        Task { @MainActor in self.acceptCatalog(c, data: data) }
    }

    private func acceptCatalog(_ c: WCatalog, data: Data) {
        guard loaded else { early = (c, data); return }
        if session.receive(c, data: data) { save(c, data: data) }
    }
    private func save(_ c: WCatalog, data: Data) {
        WatchDownloads.shared.learn(c)
        try? data.write(to: Self.catalogURL, options: .atomic)
    }
}

// MARK: - Servidor (el reloj habla directo con él)

@MainActor
final class WatchServer {
    static let shared = WatchServer()
    private var chosen: String?
    private var chosenAt = Date.distantPast
    private var probing: Task<String?, Never>?
    private let monitor = NWPathMonitor()

    private init() {
        // Al pasar del Wi-Fi de la casa a LTE (o al revés) se vuelve a buscar la dirección que contesta.
        monitor.pathUpdateHandler = { _ in Task { @MainActor in WatchServer.shared.forget() } }
        monitor.start(queue: DispatchQueue(label: "ticovibes.red"))
    }

    func forget() { chosen = nil; probing?.cancel(); probing = nil }

    /// La dirección que contesta primero: todas se prueban a la vez (antes, una por una con 3 s cada una:
    /// fuera de la casa tardaba hasta 15 s en sonar). La de la casa contesta antes cuando se está en ella.
    func base() async -> String? {
        if let c = chosen, Date().timeIntervalSince(chosenAt) < 600 { return c }
        if let p = probing { return await p.value }
        let servers = PhoneLink.shared.servers
        let p = Task<String?, Never> {
            await withTaskGroup(of: String?.self) { group in
                for s in servers {
                    group.addTask {
                        guard let u = URL(string: s + "/api/setup") else { return nil }
                        var r = URLRequest(url: u)
                        r.timeoutInterval = 4
                        guard let (_, resp) = try? await URLSession.shared.data(for: r),
                              (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
                        return s
                    }
                }
                for await s in group { if let s { group.cancelAll(); return s } }
                return nil
            }
        }
        probing = p
        let found = await p.value
        guard probing == p else { return nil }
        probing = nil
        if let found { chosen = found; chosenAt = Date() }
        return found
    }

    /// Una consulta del catálogo con la sesión actual. Si la sesión cambió mientras contestaba, no sirve.
    private func query(_ items: [URLQueryItem]) async throws -> Data {
        let token = PhoneLink.shared.token
        guard !token.isEmpty else { throw WatchCatalogError.signedOut }
        guard let b = await base() else { throw WatchCatalogError.offline }
        guard PhoneLink.shared.token == token else { throw CancellationError() }
        var c = URLComponents(string: b + "/api/library")
        c?.queryItems = items
        guard let url = c?.url else { throw WatchCatalogError.invalid }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let data: Data, resp: URLResponse
        do { (data, resp) = try await URLSession.shared.data(for: r) } catch {
            if Task.isCancelled { throw CancellationError() }
            forget()
            throw WatchCatalogError.offline
        }
        guard PhoneLink.shared.token == token else { throw CancellationError() }
        switch (resp as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200: return data
        case 401, 403: throw WatchCatalogError.signedOut
        case 409: throw WatchCatalogError.changed
        default: throw WatchCatalogError.offline
        }
    }

    func page<Row>(_ view: String, id: String? = nil, mine: Bool = false, offset: Int, snapshot: String?, limit: Int) async throws -> WatchPage<Row> {
        var q = [URLQueryItem(name: "view", value: view), URLQueryItem(name: "limit", value: String(limit)), URLQueryItem(name: "offset", value: String(offset))]
        if let id { q.append(URLQueryItem(name: "id", value: id)) }
        if mine { q.append(URLQueryItem(name: "mine", value: "1")) }
        if let snapshot { q.append(URLQueryItem(name: "snapshot", value: snapshot)) }
        return try .read(await query(q), offset: offset, limit: limit, snapshot: snapshot)
    }

    func songs(_ ids: [String]) async throws -> [WSong] {
        guard !ids.isEmpty else { return [] }
        return try WatchDetails.read(await query([URLQueryItem(name: "view", value: "details"), URLQueryItem(name: "ids", value: ids.joined(separator: ","))]), requested: ids)
    }

    func streamURL(_ s: WSong) async -> URL? {
        let token = PhoneLink.shared.token
        guard !token.isEmpty, let b = await base(), PhoneLink.shared.token == token else { return nil }
        var c = URLComponents(string: b + "/stream/" + s.id)
        var q = [URLQueryItem(name: "token", value: token)]
        // MP3/AAC suenan tal cual (empieza al instante). FLAC, ALAC y Atmos: copia AAC estéreo del servidor,
        // que pesa mucho menos por LTE y el reloj la lee seguro.
        if s.o == nil { q.append(URLQueryItem(name: "stereo", value: "1")) }
        c?.queryItems = q
        return c?.url
    }

    /// Le pide al servidor que vaya preparando la copia estéreo de las próximas canciones,
    /// así al pasar de canción suena enseguida.
    func warm(_ songs: [WSong]) {
        for s in songs where s.o == nil && !WatchDownloads.shared.has(s.id) {
            Task {
                guard let url = await streamURL(s) else { return }
                var r = URLRequest(url: url)
                r.setValue("bytes=0-1", forHTTPHeaderField: "Range")
                r.timeoutInterval = 120
                _ = try? await URLSession.shared.data(for: r)
            }
        }
    }

    func artURL(_ id: String) async -> URL? {
        let token = PhoneLink.shared.token
        guard !token.isEmpty, let b = await base(), PhoneLink.shared.token == token else { return nil }
        var c = URLComponents(string: b + "/art/" + id)
        c?.queryItems = [URLQueryItem(name: "token", value: token)]
        return c?.url
    }
}

// MARK: - Descargas en el reloj (para oír sin internet)

@MainActor
@Observable
final class WatchDownloads {
    static let shared = WatchDownloads()
    private(set) var have: Set<String> = []
    private(set) var busy: Set<String> = []
    @ObservationIgnored private var files: [String: URL] = [:]
    private var index = WatchDownloadIndex()
    private static var indexURL: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("descargas.json")
    }

    private let dir: URL = {
        let d = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("musica", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    init() {
        // Una sola lectura de la carpeta al abrir; después se sabe de memoria (antes se leía en cada canción).
        let list = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        for f in list where !f.lastPathComponent.hasPrefix(".") { files[f.deletingPathExtension().lastPathComponent] = f }
        have = Set(files.keys)
        index = (try? Data(contentsOf: Self.indexURL)).flatMap { try? JSONDecoder().decode(WatchDownloadIndex.self, from: $0) } ?? WatchDownloadIndex()
    }

    /// Anota qué canción es cada archivo (y de quién) para mostrarla sin internet.
    private func note(_ songs: [WSong], scope: String?) {
        guard let scope, !songs.isEmpty, index.add(songs, scope: scope) else { return }
        saveIndex()
    }
    private func saveIndex() { if let d = try? JSONEncoder().encode(index) { try? d.write(to: Self.indexURL, options: .atomic) } }
    func learn(_ c: WCatalog) { note((c.lists + c.albums).flatMap(\.songs).filter { files[$0.id] != nil }, scope: c.scope) }
    /// Lo descargado que esta persona puede ver.
    var songs: [WSong] { index.visible(scope: PhoneLink.shared.scope, have: have) }
    /// Archivos de una versión anterior sin nombre: se le preguntan al servidor (solo contesta lo que esta persona puede ver).
    func identify() async {
        let scope = PhoneLink.shared.scope
        for batch in WatchDetails.batches(index.unknown(have)) {
            guard let found = try? await WatchServer.shared.songs(batch), PhoneLink.shared.scope == scope else { return }
            note(found, scope: scope)
        }
    }

    func has(_ id: String) -> Bool { files[id] != nil }
    func file(_ id: String) -> URL? { files[id] }

    func download(_ songs: [WSong]) {
        var seen = Set<String>()
        let todo = songs.filter { !has($0.id) && !busy.contains($0.id) && seen.insert($0.id).inserted }
        let token = PhoneLink.shared.token, scope = PhoneLink.shared.scope
        note(songs.filter { has($0.id) }, scope: scope)
        guard !todo.isEmpty, !token.isEmpty else { return }
        busy.formUnion(todo.map(\.id))
        Task {
            var done: [String] = []
            for (n, s) in todo.enumerated() {
                guard PhoneLink.shared.token == token else { break }
                if let url = await WatchServer.shared.streamURL(s),
                   let (tmp, resp) = try? await URLSession.shared.download(from: url),
                   let http = resp as? HTTPURLResponse, http.statusCode == 200, PhoneLink.shared.token == token {
                    let dest = dir.appendingPathComponent(s.id + "." + (s.o ?? "m4a"))
                    try? FileManager.default.removeItem(at: dest)
                    if (try? FileManager.default.moveItem(at: tmp, to: dest)) != nil { files[s.id] = dest; done.append(s.id); note([s], scope: scope) }
                }
                // La pantalla se actualiza cada 5 canciones y no en cada una (con 300 se trababa).
                if done.count >= 5 || n == todo.count - 1 {
                    have.formUnion(done)
                    done.removeAll()
                }
            }
            have.formUnion(done)
            busy.subtract(todo.map(\.id))
        }
    }

    func remove(_ songs: [WSong]) {
        for s in songs { if let f = files.removeValue(forKey: s.id) { try? FileManager.default.removeItem(at: f) } }
        have.subtract(songs.map(\.id))
        index.remove(songs.map(\.id))
        saveIndex()
    }

    func bytesUsed() async -> Int64 {
        let d = dir
        return await Task.detached(priority: .utility) {
            ((try? FileManager.default.contentsOfDirectory(at: d, includingPropertiesForKeys: [.fileSizeKey])) ?? [])
                .reduce(Int64(0)) { $0 + Int64((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
        }.value
    }
}

// MARK: - Reproductor del reloj

@MainActor
@Observable
final class WatchPlayer {
    static let shared = WatchPlayer()
    private(set) var queue: [WSong] = []
    private(set) var index = 0
    private(set) var playing = false
    private(set) var loading = false
    var error: String?
    @ObservationIgnored private let player = AVPlayer()
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    @ObservationIgnored private var statusObservation: NSKeyValueObservation?
    @ObservationIgnored private var sessionActive = false
    @ObservationIgnored private var retried = false
    @ObservationIgnored private var loadID = 0

    var current: WSong? { queue.indices.contains(index) ? queue[index] : nil }

    private init() {
        player.automaticallyWaitsToMinimizeStalling = true
        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: .main) { n in
            let item = n.object as AnyObject?
            Task { @MainActor in
                let p = WatchPlayer.shared
                if item === p.player.currentItem { p.next() }
            }
        })
        observers.append(nc.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: nil, queue: .main) { n in
            let item = n.object as AnyObject?
            Task { @MainActor in
                let p = WatchPlayer.shared
                if item === p.player.currentItem { p.failed() }
            }
        })
        // Llamada, Siri o audífonos que se desconectan: se pausa sin trabarse.
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { n in
            let began = (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue
            Task { @MainActor in
                let p = WatchPlayer.shared
                if began { p.playing = false; p.sessionActive = false; p.updateNowPlaying() }
            }
        })
        observers.append(nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { n in
            let reason = (n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) ?? 0
            Task { @MainActor in
                let p = WatchPlayer.shared
                if reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
                    p.player.pause(); p.playing = false; p.sessionActive = false; p.updateNowPlaying()
                }
            }
        })
        setupRemoteCommands()
    }

    func resetSession() {
        loadID &+= 1
        player.pause()
        player.replaceCurrentItem(with: nil)
        statusObservation = nil
        queue = []; index = 0; playing = false; loading = false; retried = false; error = nil
        updateNowPlaying()
        WatchNav.shared.tab = .library
    }

    func play(_ songs: [WSong], at i: Int = 0, shuffle: Bool = false) {
        guard !PhoneLink.shared.token.isEmpty, !songs.isEmpty, songs.indices.contains(i) else { return }
        var list = songs
        var start = i
        if shuffle { list.shuffle(); start = 0 }
        queue = list
        index = start
        error = nil
        WatchNav.shared.tab = .player
        withSession { await self.load() }
    }

    /// Sigue una fila que empezó a sonar con lo que ya estaba cargado (solo si sigue siendo la misma).
    func extend(_ songs: [WSong], after started: [WSong]) {
        guard !songs.isEmpty, queue.map(\.id) == started.map(\.id) else { return }
        queue += songs
    }

    /// En el reloj la música va por audífonos o parlantes Bluetooth: watchOS muestra la lista para elegirlos.
    /// La sesión se vuelve a activar si se cortó (antes, después de una llamada el play no hacía nada).
    private func withSession(_ then: @escaping @MainActor () async -> Void) {
        if sessionActive { Task { await then() }; return }
        let session = AVAudioSession.sharedInstance(), token = PhoneLink.shared.token
        try? session.setCategory(.playback, mode: .default, policy: .longFormAudio)
        loading = true
        session.activate(options: []) { ok, _ in
            Task { @MainActor in
                let p = WatchPlayer.shared
                guard PhoneLink.shared.token == token, !token.isEmpty else { return }
                p.sessionActive = ok
                if ok { await then() } else {
                    p.loading = false
                    p.error = "Conecte unos audífonos Bluetooth para oír música en el reloj."
                }
            }
        }
    }

    private func load() async {
        loadID += 1
        let myLoad = loadID
        guard let s = current else { loading = false; return }
        loading = true
        let url: URL?
        if let local = WatchDownloads.shared.file(s.id) { url = local } else { url = await WatchServer.shared.streamURL(s) }
        guard myLoad == loadID else { return } // ya se pidió otra canción
        guard let url else {
            error = "Sin conexión con TicoVibes. Lo descargado sí suena."
            loading = false
            // Salta a la siguiente descargada, si hay.
            if let j = queue.indices.dropFirst(index + 1).first(where: { WatchDownloads.shared.has(queue[$0].id) }) { index = j; await load() }
            return
        }
        error = nil
        let item = AVPlayerItem(url: url)
        statusObservation = item.observe(\.status) { it, _ in
            let st = it.status
            Task { @MainActor in
                let p = WatchPlayer.shared
                guard p.player.currentItem === it else { return }
                if st == .failed { p.failed() } else if st == .readyToPlay { p.loading = false; p.retried = false }
            }
        }
        player.replaceCurrentItem(with: item)
        player.play()
        playing = true
        updateNowPlaying()
        // Las dos siguientes se van preparando en el servidor.
        WatchServer.shared.warm(Array(queue.dropFirst(index + 1).prefix(2)))
    }

    /// La canción no cargó: se busca de nuevo el servidor una vez; si sigue sin cargar, se pasa a la siguiente.
    private func failed() {
        loading = false
        if !retried, let s = current, !WatchDownloads.shared.has(s.id) {
            retried = true
            WatchServer.shared.forget()
            Task { await load() }
            return
        }
        retried = false
        error = "No se pudo poner «\(current?.t ?? "")»."
        if index + 1 < queue.count { index += 1; Task { await load() } } else { player.pause(); playing = false; updateNowPlaying() }
    }

    func toggle() {
        if playing { player.pause(); playing = false; updateNowPlaying(); return }
        guard current != nil else { return }
        withSession {
            let p = WatchPlayer.shared
            if p.player.currentItem == nil || p.player.currentItem?.status == .failed { await p.load() }
            else { p.player.play(); p.playing = true; p.loading = false; p.updateNowPlaying() }
        }
    }

    func next() {
        guard index + 1 < queue.count else { player.pause(); playing = false; updateNowPlaying(); return }
        index += 1
        retried = false
        withSession { await WatchPlayer.shared.load() }
    }

    func previous() {
        let t = player.currentTime().seconds
        if (t.isFinite && t > 4) || index == 0 { player.seek(to: .zero); return }
        index -= 1
        retried = false
        withSession { await WatchPlayer.shared.load() }
    }

    // Botones de los audífonos y la pantalla «Ahora suena» del reloj.
    private func setupRemoteCommands() {
        let c = MPRemoteCommandCenter.shared()
        c.playCommand.addTarget { _ in Task { @MainActor in if !WatchPlayer.shared.playing { WatchPlayer.shared.toggle() } }; return .success }
        c.pauseCommand.addTarget { _ in Task { @MainActor in if WatchPlayer.shared.playing { WatchPlayer.shared.toggle() } }; return .success }
        c.togglePlayPauseCommand.addTarget { _ in Task { @MainActor in WatchPlayer.shared.toggle() }; return .success }
        c.nextTrackCommand.addTarget { _ in Task { @MainActor in WatchPlayer.shared.next() }; return .success }
        c.previousTrackCommand.addTarget { _ in Task { @MainActor in WatchPlayer.shared.previous() }; return .success }
    }

    fileprivate func updateNowPlaying() {
        guard let s = current else { MPNowPlayingInfoCenter.default().nowPlayingInfo = nil; return }
        var info: [String: Any] = [MPMediaItemPropertyTitle: s.t, MPMediaItemPropertyArtist: s.a,
                                   MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0]
        if let d = s.d, d > 0 { info[MPMediaItemPropertyPlaybackDuration] = d }
        let t = player.currentTime().seconds
        if t.isFinite { info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = t }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}

// MARK: - Pantallas

struct WatchLibraryView: View {
    @State private var link = PhoneLink.shared
    @State private var player = WatchPlayer.shared
    var body: some View {
        List {
            if let c = link.catalog {
                let mixes = c.lists.filter { $0.id.hasPrefix("mix:") }
                let playlists = c.lists.filter { $0.id.hasPrefix("pl:") }
                if !mixes.isEmpty { Section("Para ti") { ForEach(mixes) { ListRow(list: $0) } } }
                if !playlists.isEmpty { Section("Playlists") { ForEach(playlists) { ListRow(list: $0) } } }
                Section {
                    NavigationLink("Álbumes") { if c.isLight { RemoteAlbumsView() } else { AlbumsView(albums: c.albums) } }
                    NavigationLink("Descargado") { DownloadedView() }
                }
            } else if link.loaded {
                Text("Abra TicoVibes en el iPhone una vez para pasar su música al reloj.").font(.footnote).foregroundStyle(.secondary)
            } else {
                ProgressView()
            }
        }
        .navigationTitle("TicoVibes")
        .toolbar {
            if player.current != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { WatchNav.shared.tab = .player } label: { Image(systemName: "waveform") }
                        .accessibilityLabel("Lo que suena")
                }
            }
        }
    }
}

struct ListRow: View {
    let list: WList
    var body: some View {
        NavigationLink { SongListView(list: list) } label: {
            VStack(alignment: .leading) {
                Text(list.name).lineLimit(2)
                if !list.sub.isEmpty { Text(list.sub).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
            }
        }
    }
}

struct AlbumsView: View {
    let albums: [WList]
    var body: some View {
        List(albums) { ListRow(list: $0) }.navigationTitle("Álbumes")
    }
}

/// Una canción de la lista. Es Equatable: al descargar, solo se vuelve a dibujar la fila que cambió.
struct SongRow: View, Equatable {
    let song: WSong
    let downloaded: Bool
    let action: () -> Void
    static func == (a: SongRow, b: SongRow) -> Bool { a.song.id == b.song.id && a.downloaded == b.downloaded }
    var body: some View {
        Button(action: action) {
            HStack {
                VStack(alignment: .leading) {
                    Text(song.t).lineLimit(1)
                    Text(song.a).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer()
                if downloaded { Image(systemName: "arrow.down.circle.fill").font(.caption2).foregroundStyle(.secondary) }
            }
        }
    }
}

/// Las canciones de una lista o de un álbum, de 60 en 60. Lo que ya venía completo (servidor anterior) no pide nada.
@MainActor
@Observable
final class SongPager {
    private(set) var rows: [WSong]
    private(set) var complete: Bool
    private(set) var loading = false
    private(set) var failure: String?
    @ObservationIgnored private let ids: [String]
    @ObservationIgnored private let album: String?
    @ObservationIgnored private var cursor = 0
    @ObservationIgnored private var snapshot: String?
    @ObservationIgnored private var current: Task<Void, Never>?

    init(list: WList) { rows = list.songs; ids = list.ids; album = nil; complete = list.ids.isEmpty || !list.songs.isEmpty }
    init(album: String) { rows = []; ids = []; self.album = album; complete = false }

    /// La página siguiente. Si ya se está pidiendo, espera esa.
    func more() async {
        if let current { await current.value; return }
        guard !complete else { return }
        loading = true; failure = nil
        let t = Task { await load() }
        current = t
        await t.value
        current = nil
        loading = false
    }

    private func load() async {
        do {
            if let album {
                let p: WatchPage<WatchTrack> = try await WatchServer.shared.page("tracks", id: album, offset: cursor, snapshot: snapshot, limit: 60)
                let known = Set(rows.map(\.id))
                rows += p.rows.compactMap(\.song).filter { !known.contains($0.id) }
                snapshot = p.page.snapshot
                if let next = p.page.nextOffset { cursor = next } else { complete = true }
            } else {
                let batch = Array(ids.dropFirst(cursor).prefix(60))
                rows += try await WatchServer.shared.songs(batch)
                cursor += batch.count
                complete = cursor >= ids.count
            }
        } catch WatchCatalogError.changed {
            rows = []; cursor = 0; snapshot = nil
            failure = WatchCatalogError.changed.localizedDescription
        } catch is CancellationError {
        } catch { failure = error.localizedDescription }
    }

    /// Todo lo que falta. Falso si no se pudo.
    func all() async -> Bool {
        while !complete {
            await more()
            if failure != nil || Task.isCancelled { return false }
        }
        return true
    }
    /// Lo descargado de esta lista, para cuando no hay conexión.
    func downloaded(_ have: [WSong]) -> [WSong] { let mine = Set(ids); return have.filter { mine.contains($0.id) } }
}

struct SongListView: View {
    let name: String
    @State private var pager: SongPager
    @State private var dl = WatchDownloads.shared
    @State private var busy = false

    init(list: WList) { name = list.name; _pager = State(initialValue: SongPager(list: list)) }
    init(album: WatchAlbum) { name = album.title; _pager = State(initialValue: SongPager(album: album.id)) }

    var body: some View {
        let offline = pager.failure != nil && pager.rows.isEmpty
        let songs = offline ? pager.downloaded(dl.songs) : pager.rows
        let all = (pager.complete || offline) && !songs.isEmpty && songs.allSatisfy { dl.have.contains($0.id) }
        let downloading = !dl.busy.isEmpty && songs.contains { dl.busy.contains($0.id) }
        List {
            if !songs.isEmpty {
                Button { play(songs, at: 0) } label: { Label("Reproducir", systemImage: "play.fill") }
                Button { withAll(songs) { WatchPlayer.shared.play($0, shuffle: true) } } label: { Label("Aleatorio", systemImage: "shuffle") }
                    .disabled(busy)
                Button {
                    if all { dl.remove(songs) } else if !downloading { withAll(songs) { dl.download($0) } }
                } label: {
                    Label(all ? "Quitar del reloj" : (downloading ? "Descargando…" : "Descargar al reloj"),
                          systemImage: all ? "trash" : "arrow.down.circle")
                }
                .disabled(busy)
                ForEach(songs.indices, id: \.self) { i in
                    SongRow(song: songs[i], downloaded: dl.have.contains(songs[i].id)) { play(songs, at: i) }
                        .equatable()
                }
            }
            if let failure = pager.failure {
                Text(failure).font(.footnote).foregroundStyle(.secondary)
                Button("Reintentar") { Task { await pager.more() } }
            } else if !pager.complete {
                // Al llegar al final de lo cargado se pide la página siguiente.
                ProgressView().id(pager.rows.count).task { await pager.more() }
            } else if songs.isEmpty {
                Text("No hay canciones.").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .navigationTitle(name)
    }

    /// Suena ya con lo cargado; lo que falta de la lista se agrega a la fila apenas llega.
    private func play(_ songs: [WSong], at i: Int) {
        WatchPlayer.shared.play(songs, at: i)
        guard !pager.complete, pager.failure == nil else { return }
        Task { if await pager.all() { WatchPlayer.shared.extend(Array(pager.rows.dropFirst(songs.count)), after: songs) } }
    }
    private func withAll(_ songs: [WSong], _ use: @escaping @MainActor ([WSong]) -> Void) {
        if pager.complete || pager.failure != nil { use(songs); return }
        busy = true
        Task {
            _ = await pager.all()
            busy = false
            use(pager.rows.isEmpty ? songs : pager.rows)
        }
    }
}

/// Álbumes de Mi biblioteca (o todos, si está vacía), por páginas y solo al abrir esta pantalla.
struct RemoteAlbumsView: View {
    @State private var albums: [WatchAlbum] = []
    @State private var mine = true
    @State private var next: Int? = 0
    @State private var snapshot: String?
    @State private var failure: String?
    var body: some View {
        List {
            ForEach(albums) { a in
                NavigationLink { SongListView(album: a) } label: {
                    VStack(alignment: .leading) {
                        Text(a.title).lineLimit(2)
                        if let artist = a.artist, !artist.isEmpty { Text(artist).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
                    }
                }
            }
            if let failure {
                Text(failure).font(.footnote).foregroundStyle(.secondary)
                Button("Reintentar") { self.failure = nil }
            } else if let offset = next {
                ProgressView().id("\(mine)|\(offset)").task { await load(offset) }
            } else if albums.isEmpty {
                Text("Todavía no hay álbumes.").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .navigationTitle("Álbumes")
    }
    private func load(_ offset: Int) async {
        do {
            let p: WatchPage<WatchAlbum> = try await WatchServer.shared.page("albums", mine: mine, offset: offset, snapshot: snapshot, limit: 40)
            guard !Task.isCancelled, next == offset else { return }
            if mine, p.page.total == 0 { mine = false; return }
            let known = Set(albums.map(\.id))
            albums += p.rows.filter { !known.contains($0.id) }
            snapshot = p.page.snapshot
            next = p.page.nextOffset
        } catch WatchCatalogError.changed {
            albums = []; snapshot = nil; next = 0
            failure = WatchCatalogError.changed.localizedDescription
        } catch is CancellationError {
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }
}

struct DownloadedView: View {
    @State private var dl = WatchDownloads.shared
    @State private var bytes: Int64 = 0
    var body: some View {
        let songs = dl.songs
        List {
            if songs.isEmpty {
                Text("Nada descargado. Abra una playlist o un álbum y toque «Descargar al reloj».").font(.footnote).foregroundStyle(.secondary)
            } else {
                Text(ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file) + " en el reloj").font(.caption2).foregroundStyle(.secondary)
                Button { WatchPlayer.shared.play(songs, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                ForEach(songs.indices, id: \.self) { i in
                    Button { WatchPlayer.shared.play(songs, at: i) } label: { Text(songs[i].t).lineLimit(1) }
                }
            }
        }
        .navigationTitle("Descargado")
        .task(id: dl.have) { bytes = await dl.bytesUsed() }
        .task { await dl.identify() }
    }
}

/// Lo que suena en el reloj.
struct WatchPlayerView: View {
    @State private var p = WatchPlayer.shared
    @State private var art: URL?
    var body: some View {
        VStack(spacing: 6) {
            AsyncImage(url: art) { img in img.resizable().scaledToFill() } placeholder: {
                Image(systemName: "applewatch.radiowaves.left.and.right").font(.title2).foregroundStyle(.secondary)
            }
            .frame(width: 60, height: 60).background(Color.gray.opacity(0.25)).clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay { if p.loading { ProgressView() } }
            Text(p.current?.t ?? "En el reloj").font(.headline).lineLimit(1)
            Text(p.error ?? p.current?.a ?? "Elija música arriba").font(.caption2).foregroundStyle(p.error == nil ? Color.secondary : Color.red).lineLimit(2)
            HStack(spacing: 14) {
                Button { p.previous() } label: { Image(systemName: "backward.fill") }
                Button { p.toggle() } label: { Image(systemName: p.playing ? "pause.fill" : "play.fill").font(.title2) }
                Button { p.next() } label: { Image(systemName: "forward.fill") }
            }
            .buttonStyle(.plain)
            VolumeView(origin: .local).frame(height: 24)
        }
        .padding(.horizontal)
        .task(id: p.current?.id) { art = nil; if let id = p.current?.id { art = await WatchServer.shared.artURL(id) } }
    }
}

/// Control de la música que suena en el iPhone.
struct PhoneRemoteView: View {
    @State private var link = PhoneLink.shared
    var body: some View {
        VStack(spacing: 6) {
            Group {
                if let art = link.art { Image(uiImage: art).resizable().scaledToFill() }
                else { Image(systemName: "iphone").font(.title).foregroundStyle(.secondary) }
            }
            .frame(width: 60, height: 60)
            .background(Color.gray.opacity(0.25))
            .clipShape(RoundedRectangle(cornerRadius: 8))
            Text(link.title.isEmpty ? "En el iPhone" : link.title).font(.headline).lineLimit(1)
            Text(!link.reachable ? "iPhone fuera de alcance" : (link.title.isEmpty ? "Nada sonando en el iPhone" : link.artist))
                .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            HStack(spacing: 14) {
                Button { link.send("previous") } label: { Image(systemName: "backward.fill") }
                Button { link.send("toggle") } label: { Image(systemName: link.playing ? "pause.fill" : "play.fill").font(.title2) }
                Button { link.send("next") } label: { Image(systemName: "forward.fill") }
            }
            .buttonStyle(.plain)
            VolumeView(origin: .companion).frame(height: 24)
        }
        .padding(.horizontal)
    }
}

/// El control de volumen del sistema responde a la corona digital.
struct VolumeView: WKInterfaceObjectRepresentable {
    var origin: WKInterfaceVolumeControl.Origin
    func makeWKInterfaceObject(context: Context) -> WKInterfaceVolumeControl { WKInterfaceVolumeControl(origin: origin) }
    func updateWKInterfaceObject(_ obj: WKInterfaceVolumeControl, context: Context) {}
}
