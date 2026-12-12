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
        let p = AudioPlayer.shared
        let title = p.current?.title ?? ""
        let key = "\(p.current?.id ?? "")|\(p.isPlaying)|\(AppModel.shared.token.hashValue)"
        sendCatalogIfNeeded()
        guard key != lastKey else { return }
        lastKey = key
        var ctx: [String: Any] = ["title": title, "artist": p.current?.songArtist ?? "", "playing": p.isPlaying]
        ctx.merge(credentials()) { a, _ in a }
        guard let cur = p.current else { try? s.updateApplicationContext(ctx); return }
        Task {
            // Carátula chiquita (el contexto tiene límite de tamaño).
            if let (data, _) = try? await URLSession.shared.data(from: AppModel.shared.api.artURL(cur.id)),
               let img = UIImage(data: data), let small = img.preparingThumbnail(of: CGSize(width: 120, height: 120))?.jpegData(compressionQuality: 0.7) {
                ctx["art"] = small
            }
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

    private var catalogSentAt = Date.distantPast
    private var catalogKey = ""

    /// Lista de lo que el reloj puede poner solo: Para ti, playlists y los álbumes de Mi biblioteca.
    /// Va como archivo (el contexto tiene límite de tamaño). Se manda al cambiar algo o cada 30 min.
    private func sendCatalogIfNeeded() {
        let app = AppModel.shared
        guard !app.library.albums.isEmpty, Date().timeIntervalSince(catalogSentAt) > 60 else { return }
        Task {
            let mixes = (try? await app.api.mixes()) ?? []
            func song(_ m: MediaItem) -> [String: Any] {
                var d: [String: Any] = ["id": m.id, "t": m.title, "a": m.songArtist, "d": m.seconds]
                if !m.playsDirectly { d["q"] = "stereo=1" } // Dolby Atmos: copia estéreo
                return d
            }
            func list(_ id: String, _ name: String, _ sub: String?, _ songs: [MediaItem]) -> [String: Any] {
                ["id": id, "name": name, "sub": sub ?? "", "songs": songs.filter(\.isAudio).prefix(300).map(song)]
            }
            var lists: [[String: Any]] = []
            for m in mixes { lists.append(list("mix:" + m.id, m.name, m.subtitle, m.songs.compactMap { app.library.item($0) })) }
            for p in app.playlists + app.sharedPlaylists { lists.append(list("pl:" + p.id, p.name, p.ownerName.map { "De \($0)" }, app.songs(of: p))) }
            let albums = (app.myLibrary.albums.isEmpty ? app.library.albums : app.myLibrary.albums)
                .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }.prefix(400)
            let albumLists = albums.map { list("al:" + $0.id, $0.title, $0.artist, $0.tracks) }
            let catalog: [String: Any] = ["lists": lists, "albums": albumLists]
            guard let data = try? JSONSerialization.data(withJSONObject: catalog) else { return }
            let key = String(data.hashValue)
            guard key != catalogKey || Date().timeIntervalSince(catalogSentAt) > 1800 else { return }
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("reloj-catalogo.json")
            guard (try? data.write(to: url, options: .atomic)) != nil else { return }
            let s = WCSession.default
            guard s.activationState == .activated, s.isPaired, s.isWatchAppInstalled else { return }
            s.outstandingFileTransfers.forEach { $0.cancel() } // solo vale la más nueva
            s.transferFile(url, metadata: ["kind": "catalog"])
            catalogKey = key
            catalogSentAt = Date()
        }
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
        Task { @MainActor in self.lastKey = ""; self.push() }
    }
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
