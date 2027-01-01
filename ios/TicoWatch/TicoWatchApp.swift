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

struct WSong: Codable, Hashable, Identifiable {
    let id: String
    let t: String
    let a: String
    let d: Double?
    let q: String?
    /// Extensión del original cuando el reloj lo puede sonar tal cual (mp3/aac): sin esperar a que el servidor lo convierta.
    let o: String?
}

struct WList: Codable, Hashable, Identifiable {
    let id: String
    let name: String
    let sub: String
    let songs: [WSong]
}

struct WCatalog: Codable {
    var lists: [WList]
    var albums: [WList]
    var scope: String?
}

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
    var catalog: WCatalog?
    private(set) var loaded = false
    private(set) var servers: [String] = UserDefaults.standard.stringArray(forKey: "servers") ?? []
    private(set) var token: String = UserDefaults.standard.string(forKey: "token") ?? ""
    @ObservationIgnored private var artData: Data?
    @ObservationIgnored private var pendingCatalog: (catalog: WCatalog, data: Data)?

    nonisolated private static var catalogURL: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("catalogo.json")
    }

    private var scope: String? {
        guard !token.isEmpty else { return nil }
        return SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    override init() {
        super.init()
        let initialScope = scope
        // El catálogo (miles de canciones) se lee fuera de la pantalla: la app abre al instante.
        Task.detached(priority: .userInitiated) {
            let c = (try? Data(contentsOf: Self.catalogURL)).flatMap { try? JSONDecoder().decode(WCatalog.self, from: $0) }
            await MainActor.run {
                if self.catalog == nil, let initialScope, self.scope == initialScope, c?.scope == initialScope { self.catalog = c }
                self.loaded = true
            }
        }
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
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
            catalog = nil
            loaded = true
            try? FileManager.default.removeItem(at: Self.catalogURL)
            WatchServer.shared.forget()
            WatchPlayer.shared.resetSession()
            // WCSession no garantiza orden entre el contexto y la transferencia de archivo.
            let pending = pendingCatalog
            pendingCatalog = nil
            if let pending, let scope, pending.catalog.scope == scope {
                acceptCatalog(pending.catalog, data: pending.data)
            }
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
        guard let fileScope = c.scope else { return }
        guard let scope, fileScope == scope else {
            pendingCatalog = (c, data) // nunca se guarda ni muestra antes de comprobar la cuenta
            return
        }
        pendingCatalog = nil
        try? data.write(to: Self.catalogURL, options: .atomic)
        catalog = c; loaded = true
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
    }

    func has(_ id: String) -> Bool { files[id] != nil }
    func file(_ id: String) -> URL? { files[id] }

    func download(_ songs: [WSong]) {
        var seen = Set<String>()
        let todo = songs.filter { !has($0.id) && !busy.contains($0.id) && seen.insert($0.id).inserted }
        let token = PhoneLink.shared.token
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
                    if (try? FileManager.default.moveItem(at: tmp, to: dest)) != nil { files[s.id] = dest; done.append(s.id) }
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
                    NavigationLink("Álbumes") { AlbumsView(albums: c.albums) }
                    NavigationLink("Descargado") { DownloadedView(catalog: c) }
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

struct SongListView: View {
    let list: WList
    @State private var dl = WatchDownloads.shared
    var body: some View {
        let songs = list.songs
        let all = songs.allSatisfy { dl.have.contains($0.id) }
        let busy = !dl.busy.isEmpty && songs.contains { dl.busy.contains($0.id) }
        List {
            Button { WatchPlayer.shared.play(songs) } label: { Label("Reproducir", systemImage: "play.fill") }
            Button { WatchPlayer.shared.play(songs, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
            Button {
                if all { dl.remove(songs) } else if !busy { dl.download(songs) }
            } label: {
                Label(all ? "Quitar del reloj" : (busy ? "Descargando…" : "Descargar al reloj"),
                      systemImage: all ? "trash" : "arrow.down.circle")
            }
            ForEach(songs.indices, id: \.self) { i in
                SongRow(song: songs[i], downloaded: dl.have.contains(songs[i].id)) { WatchPlayer.shared.play(songs, at: i) }
                    .equatable()
            }
        }
        .navigationTitle(list.name)
    }
}

struct DownloadedView: View {
    let catalog: WCatalog
    @State private var dl = WatchDownloads.shared
    @State private var songs: [WSong]?
    @State private var bytes: Int64 = 0
    var body: some View {
        List {
            if let songs {
                if songs.isEmpty {
                    Text("Nada descargado. Abra una playlist o un álbum y toque «Descargar al reloj».").font(.footnote).foregroundStyle(.secondary)
                } else {
                    Text(ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file) + " en el reloj").font(.caption2).foregroundStyle(.secondary)
                    Button { WatchPlayer.shared.play(songs, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                    ForEach(songs.indices, id: \.self) { i in
                        Button { WatchPlayer.shared.play(songs, at: i) } label: { Text(songs[i].t).lineLimit(1) }
                    }
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle("Descargado")
        // Se arma una vez al abrir (antes se recorrían todas las canciones y la carpeta en cada redibujo).
        .task(id: dl.have) {
            let have = dl.have
            let all = catalog.lists + catalog.albums
            songs = await Task.detached(priority: .userInitiated) {
                var seen = Set<String>()
                return all.flatMap(\.songs).filter { have.contains($0.id) && seen.insert($0.id).inserted }
            }.value
            bytes = await dl.bytesUsed()
        }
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
