import CryptoKit
import Foundation
import UIKit
import WatchConnectivity

/// Enlace con el Apple Watch: le manda lo que suena y hace lo que el reloj pide (play/pausa, siguiente, anterior).
@MainActor
final class WatchLink: NSObject, WCSessionDelegate {
    static let shared = WatchLink()
    private var lastKey = ""
    private var timer: Timer?

    func start() {
        guard WCSession.isSupported(), timer == nil else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
        // Cada 2 s se revisa si cambió la canción o la pausa; solo entonces se manda al reloj.
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
            Task { @MainActor in WatchLink.shared.push() }
        }
    }

    private func push() {
        let s = WCSession.default
        guard s.activationState == .activated, s.isPaired, s.isWatchAppInstalled else { return }
        let app = AppModel.shared, api = AppModel.shared.api
        let p = AudioPlayer.shared
        let title = p.current?.title ?? ""
        let key = "\(p.current?.id ?? "")|\(p.isPlaying)|\(app.token.hashValue)|\(api.baseURL)"
        sendCatalogIfNeeded()
        guard key != lastKey else { return }
        var ctx: [String: Any] = ["title": title, "artist": p.current?.songArtist ?? "", "playing": p.isPlaying]
        ctx.merge(credentials()) { a, _ in a }
        // Las credenciales y el cierre de sesión no deben esperar por una carátula.
        do {
            try s.updateApplicationContext(ctx)
            lastKey = key
        } catch { return } // el temporizador vuelve a intentarlo
        guard let cur = p.current, !api.token.isEmpty else { return }
        Task {
            // Carátula chiquita (el contexto tiene límite de tamaño).
            if let (data, _) = try? await URLSession.shared.data(from: api.artURL(cur.id)),
               let img = UIImage(data: data), let small = img.preparingThumbnail(of: CGSize(width: 120, height: 120))?.jpegData(compressionQuality: 0.7) {
                ctx["art"] = small
            }
            guard self.lastKey == key, app.token == api.token, app.api.baseURL == api.baseURL else { return }
            try? s.updateApplicationContext(ctx)
        }
    }

    // MARK: Música sola en el reloj

    /// Con qué servidor y sesión habla el reloj por su cuenta (Wi-Fi o LTE, sin el iPhone cerca):
    /// primero las direcciones de la casa y al final la de internet (Cloudflare, solo música).
    private func credentials() -> [String: Any] {
        let app = AppModel.shared
        var servers: [String] = []
        if let a = app.activeURL?.absoluteString, !app.away { servers.append(a) }
        servers += app.lanServers + [app.serverText] + app.knownServers + [app.awayText]
        var seen = Set<String>()
        servers = servers.compactMap { Api.normalize($0)?.absoluteString }.filter { !$0.isEmpty && seen.insert($0).inserted }
        return ["servers": servers, "token": app.token, "user": app.user?.name ?? ""]
    }

    private var catalogCheckedAt = Date.distantPast
    private var lastCatalog: Data?
    private var catalogToken = ""

    /// Lista de lo que el reloj puede poner solo: Para ti, playlists y (con un servidor anterior) los álbumes de Mi biblioteca.
    /// Va como archivo (el contexto tiene límite de tamaño). Se revisa cada 5 min y solo se manda si cambió
    /// (antes se armaba cada minuto y se mandaba igual cada 30 min: el reloj volvía a leer miles de canciones).
    private func sendCatalogIfNeeded() {
        let app = AppModel.shared, api = AppModel.shared.api
        if catalogToken != api.token {
            catalogToken = api.token
            resendCatalog()
            WCSession.default.outstandingFileTransfers.forEach { $0.cancel() }
        }
        guard !api.token.isEmpty, app.library.hasMusic, Date().timeIntervalSince(catalogCheckedAt) > 300 else { return }
        catalogCheckedAt = Date()
        Task {
            // Con el catálogo por páginas el reloj recibe solo un índice (nombres e ids): las canciones y los álbumes se los
            // pide él al servidor al abrirlos. Si las mezclas fallaron no se manda una lista recortada: se reintenta luego.
            let light = app.library.isPartial
            let found = try? await api.mixes()
            if light && found == nil { return }
            let mixes = found ?? []
            guard app.token == api.token, app.api.baseURL == api.baseURL else { return }
            func song(_ m: MediaItem) -> [String: Any] {
                var d: [String: Any] = ["id": m.id, "t": m.title, "a": m.songArtist, "d": m.seconds]
                if !m.playsDirectly { d["q"] = "stereo=1" } // Dolby Atmos: copia estéreo
                if let o = Self.watchDirect(m) { d["o"] = o }
                return d
            }
            func list(_ id: String, _ name: String, _ sub: String?, _ songs: [MediaItem]) -> [String: Any] {
                ["id": id, "name": name, "sub": sub ?? "", "songs": songs.filter(\.isAudio).prefix(300).map(song)]
            }
            func index(_ id: String, _ name: String, _ sub: String?, _ ids: [String]) -> [String: Any] {
                ["id": id, "name": name, "sub": sub ?? "", "ids": Array(ids.prefix(300))]
            }
            var lists: [[String: Any]] = []
            for m in mixes { lists.append(light ? index("mix:" + m.id, m.name, m.subtitle, m.songs) : list("mix:" + m.id, m.name, m.subtitle, m.songs.compactMap { app.library.item($0) })) }
            for p in app.playlists + app.sharedPlaylists {
                let sub = p.ownerName.map { "De \($0)" }
                lists.append(light ? index("pl:" + p.id, p.name, sub, p.songs) : list("pl:" + p.id, p.name, sub, app.songs(of: p)))
            }
            let albums = light ? [] : (app.myLibrary.albums.isEmpty ? app.library.albums : app.myLibrary.albums)
                .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }.prefix(400)
            let albumLists = albums.map { list("al:" + $0.id, $0.title, $0.artist, $0.tracks) }
            let scope = SHA256.hash(data: Data(api.token.utf8)).map { String(format: "%02x", $0) }.joined()
            let catalog: [String: Any] = ["v": light ? 2 : 1, "lists": lists, "albums": albumLists, "scope": scope]
            // El JSON (varios MB) se arma fuera de la pantalla del iPhone, con las llaves en orden fijo para poder comparar.
            let data = await Task.detached(priority: .utility) {
                try? JSONSerialization.data(withJSONObject: catalog, options: [.sortedKeys])
            }.value
            guard let data, data != lastCatalog, app.token == api.token, app.api.baseURL == api.baseURL else { return }
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("reloj-catalogo.json")
            guard (try? data.write(to: url, options: .atomic)) != nil else { return }
            let s = WCSession.default
            guard s.activationState == .activated, s.isPaired, s.isWatchAppInstalled else { return }
            s.outstandingFileTransfers.forEach { $0.cancel() } // solo vale la más nueva
            s.transferFile(url, metadata: ["kind": "catalog"])
            lastCatalog = data
        }
    }

    /// MP3 y AAC el reloj los suena tal cual, sin esperar a que el servidor haga la copia estéreo.
    nonisolated private static func watchDirect(_ m: MediaItem) -> String? {
        let e = (m.ext ?? "").lowercased()
        let codec = (m.audioCodec ?? "").lowercased()
        if e == "mp3", codec.isEmpty || codec == "mp3" { return "mp3" }
        if ["m4a", "aac", "mp4"].contains(e), codec == "aac", m.atmos != true { return "m4a" }
        return nil
    }

    private func run(_ command: String) {
        let p = AudioPlayer.shared
        switch command {
        case "toggle": p.togglePlay()
        case "next": p.next()
        case "previous": p.previous()
        default: break
        }
        lastKey = ""
        push()
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        Task { @MainActor in self.lastKey = ""; self.resendCatalog(); self.push() }
    }
    /// Reloj nuevo o app del reloj recién instalada: se le vuelve a mandar el catálogo.
    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in self.lastKey = ""; self.resendCatalog(); self.push() }
    }
    private func resendCatalog() { lastCatalog = nil; catalogCheckedAt = .distantPast }
    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}
    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        guard let c = message["command"] as? String else { return }
        Task { @MainActor in self.run(c) }
    }
    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        guard let c = userInfo["command"] as? String else { return }
        Task { @MainActor in self.run(c) }
    }
}
