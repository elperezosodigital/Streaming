import AVFoundation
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
        WindowGroup {
            TabView {
                NavigationStack { WatchLibraryView() }
                WatchPlayerView()
                PhoneRemoteView()
            }
            .tabViewStyle(.verticalPage)
        }
    }
}

// MARK: - Datos que manda el iPhone

struct WSong: Codable, Hashable, Identifiable {
    let id: String
    let t: String
    let a: String
    let d: Double?
    let q: String?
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
    private(set) var servers: [String] = UserDefaults.standard.stringArray(forKey: "servers") ?? []
    private(set) var token: String = UserDefaults.standard.string(forKey: "token") ?? ""

    private static var catalogURL: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("catalogo.json")
    }

    override init() {
        super.init()
        if let data = try? Data(contentsOf: Self.catalogURL) { catalog = try? JSONDecoder().decode(WCatalog.self, from: data) }
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func send(_ command: String) {
        guard WCSession.default.activationState == .activated else { return }
        if command == "toggle" { playing.toggle() } // se ve al instante; el iPhone confirma
        WCSession.default.sendMessage(["command": command], replyHandler: nil) { _ in
            WCSession.default.transferUserInfo(["command": command])
        }
    }

    private func apply(_ c: [String: Any]) {
        title = c["title"] as? String ?? ""
        artist = c["artist"] as? String ?? ""
        playing = c["playing"] as? Bool ?? false
        if let data = c["art"] as? Data { art = UIImage(data: data) } else if title.isEmpty { art = nil }
        if let s = c["servers"] as? [String], !s.isEmpty, s != servers {
            servers = s
            UserDefaults.standard.set(s, forKey: "servers")
            WatchServer.shared.forget()
        }
        if let t = c["token"] as? String, !t.isEmpty, t != token {
            token = t
            UserDefaults.standard.set(t, forKey: "token")
        }
    }

    private func saveCatalog(from file: URL) {
        guard let data = try? Data(contentsOf: file), let c = try? JSONDecoder().decode(WCatalog.self, from: data) else { return }
        try? data.write(to: Self.catalogURL, options: .atomic)
        catalog = c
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
        // El archivo se borra al volver de este método: se copia antes.
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".json")
        try? FileManager.default.copyItem(at: file.fileURL, to: tmp)
        Task { @MainActor in self.saveCatalog(from: tmp); try? FileManager.default.removeItem(at: tmp) }
    }
}

// MARK: - Servidor (el reloj habla directo con él)

@MainActor
final class WatchServer {
    static let shared = WatchServer()
    private var chosen: String?

    func forget() { chosen = nil }

    /// La primera dirección que contesta: la casa si está en el Wi-Fi de la casa, si no la de internet.
    func base() async -> String? {
        if let c = chosen { return c }
        for s in PhoneLink.shared.servers {
            guard let u = URL(string: s + "/api/setup") else { continue }
            var r = URLRequest(url: u)
            r.timeoutInterval = 3
            if let (_, resp) = try? await URLSession.shared.data(for: r), (resp as? HTTPURLResponse)?.statusCode == 200 {
                chosen = s
                return s
            }
        }
        return nil
    }

    func streamURL(_ s: WSong) async -> URL? {
        guard let b = await base() else { return nil }
        var c = URLComponents(string: b + "/stream/" + s.id)
        var q = [URLQueryItem(name: "token", value: PhoneLink.shared.token)]
        if s.q == "stereo=1" { q.append(URLQueryItem(name: "stereo", value: "1")) }
        c?.queryItems = q
        return c?.url
    }

    func artURL(_ id: String) async -> URL? {
        guard let b = await base() else { return nil }
        var c = URLComponents(string: b + "/art/" + id)
        c?.queryItems = [URLQueryItem(name: "token", value: PhoneLink.shared.token)]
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

    private let dir: URL = {
        let d = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("musica", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    init() {
        let files = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        have = Set(files.map { ($0 as NSString).deletingPathExtension })
    }

    func file(_ id: String) -> URL? {
        guard have.contains(id) else { return nil }
        return (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil))?
            .first { $0.deletingPathExtension().lastPathComponent == id }
    }

    func download(_ songs: [WSong]) {
        Task {
            for s in songs where !have.contains(s.id) && !busy.contains(s.id) {
                busy.insert(s.id)
                defer { busy.remove(s.id) }
                guard let url = await WatchServer.shared.streamURL(s),
                      let (tmp, resp) = try? await URLSession.shared.download(from: url),
                      let http = resp as? HTTPURLResponse, http.statusCode == 200 else { continue }
                let ext = (http.mimeType ?? "").contains("flac") ? "flac" : (http.mimeType ?? "").contains("mpeg") ? "mp3" : "m4a"
                let dest = dir.appendingPathComponent(s.id + "." + ext)
                try? FileManager.default.removeItem(at: dest)
                if (try? FileManager.default.moveItem(at: tmp, to: dest)) != nil { have.insert(s.id) }
            }
        }
    }

    func remove(_ songs: [WSong]) {
        for s in songs { if let f = file(s.id) { try? FileManager.default.removeItem(at: f) }; have.remove(s.id) }
    }

    var bytesUsed: Int64 {
        ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.fileSizeKey])) ?? [])
            .reduce(0) { $0 + Int64((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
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
    var error: String?
    private let player = AVPlayer()
    private var endObserver: NSObjectProtocol?

    var current: WSong? { queue.indices.contains(index) ? queue[index] : nil }

    init() {
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: .main) { _ in
            Task { @MainActor in WatchPlayer.shared.next() }
        }
    }

    func play(_ songs: [WSong], at i: Int = 0, shuffle: Bool = false) {
        var list = songs
        var start = i
        if shuffle { list.shuffle(); start = 0 }
        queue = list
        index = start
        error = nil
        // En el reloj la música va por audífonos o parlantes Bluetooth: watchOS muestra la lista para elegirlos.
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, policy: .longFormAudio)
        session.activate(options: []) { ok, _ in
            Task { @MainActor in
                if ok { await self.load() } else { self.error = "Conecte unos audífonos Bluetooth para oír música en el reloj." }
            }
        }
    }

    private func load() async {
        guard let s = current else { return }
        let url: URL?
        if let local = WatchDownloads.shared.file(s.id) { url = local } else { url = await WatchServer.shared.streamURL(s) }
        guard let url else {
            error = "Sin conexión con TicoVibes. Lo descargado sí suena."
            // Salta a la siguiente descargada, si hay.
            if let j = queue.indices.dropFirst(index + 1).first(where: { WatchDownloads.shared.have.contains(queue[$0].id) }) { index = j; await load() }
            return
        }
        player.replaceCurrentItem(with: AVPlayerItem(url: url))
        player.play()
        playing = true
    }

    func toggle() {
        if playing { player.pause(); playing = false }
        else if player.currentItem == nil { Task { await load() } }
        else { player.play(); playing = true }
    }

    func next() {
        guard index + 1 < queue.count else { player.pause(); playing = false; return }
        index += 1
        Task { await load() }
    }

    func previous() {
        if player.currentTime().seconds > 4 || index == 0 { player.seek(to: .zero); return }
        index -= 1
        Task { await load() }
    }
}

// MARK: - Pantallas

struct WatchLibraryView: View {
    @State private var link = PhoneLink.shared
    var body: some View {
        List {
            if let c = link.catalog {
                let mixes = c.lists.filter { $0.id.hasPrefix("mix:") }
                let playlists = c.lists.filter { $0.id.hasPrefix("pl:") }
                if !mixes.isEmpty { Section("Para ti") { ForEach(mixes) { listLink($0) } } }
                if !playlists.isEmpty { Section("Playlists") { ForEach(playlists) { listLink($0) } } }
                Section {
                    NavigationLink("Álbumes") { List(c.albums) { listLink($0) }.navigationTitle("Álbumes") }
                    NavigationLink("Descargado") { DownloadedView(catalog: c) }
                }
            } else {
                Text("Abra TicoVibes en el iPhone una vez para pasar su música al reloj.").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .navigationTitle("TicoVibes")
    }

    private func listLink(_ l: WList) -> some View {
        NavigationLink { SongListView(list: l) } label: {
            VStack(alignment: .leading) {
                Text(l.name).lineLimit(2)
                if !l.sub.isEmpty { Text(l.sub).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
            }
        }
    }
}

struct SongListView: View {
    let list: WList
    @State private var dl = WatchDownloads.shared
    var body: some View {
        let all = list.songs.allSatisfy { dl.have.contains($0.id) }
        List {
            Button { WatchPlayer.shared.play(list.songs) } label: { Label("Reproducir", systemImage: "play.fill") }
            Button { WatchPlayer.shared.play(list.songs, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
            Button {
                if all { dl.remove(list.songs) } else { dl.download(list.songs) }
            } label: {
                Label(all ? "Quitar del reloj" : (list.songs.contains { dl.busy.contains($0.id) } ? "Descargando…" : "Descargar al reloj"),
                      systemImage: all ? "trash" : "arrow.down.circle")
            }
            ForEach(Array(list.songs.enumerated()), id: \.offset) { i, s in
                Button { WatchPlayer.shared.play(list.songs, at: i) } label: {
                    HStack {
                        VStack(alignment: .leading) {
                            Text(s.t).lineLimit(1)
                            Text(s.a).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer()
                        if dl.have.contains(s.id) { Image(systemName: "arrow.down.circle.fill").font(.caption2).foregroundStyle(.secondary) }
                    }
                }
            }
        }
        .navigationTitle(list.name)
    }
}

struct DownloadedView: View {
    let catalog: WCatalog
    @State private var dl = WatchDownloads.shared
    var body: some View {
        var seen = Set<String>()
        let songs = (catalog.lists + catalog.albums).flatMap(\.songs).filter { dl.have.contains($0.id) && seen.insert($0.id).inserted }
        return List {
            if songs.isEmpty {
                Text("Nada descargado. Abra una playlist o un álbum y toque «Descargar al reloj».").font(.footnote).foregroundStyle(.secondary)
            } else {
                Text(ByteCountFormatter.string(fromByteCount: dl.bytesUsed, countStyle: .file) + " en el reloj").font(.caption2).foregroundStyle(.secondary)
                Button { WatchPlayer.shared.play(songs, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                ForEach(Array(songs.enumerated()), id: \.offset) { i, s in
                    Button { WatchPlayer.shared.play(songs, at: i) } label: { Text(s.t).lineLimit(1) }
                }
            }
        }
        .navigationTitle("Descargado")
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
            Text(link.title.isEmpty ? "Nada sonando en el iPhone" : link.artist).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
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
