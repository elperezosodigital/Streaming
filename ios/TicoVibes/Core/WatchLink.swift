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
        let key = "\(p.current?.id ?? "")|\(p.isPlaying)"
        guard key != lastKey else { return }
        lastKey = key
        var ctx: [String: Any] = ["title": title, "artist": p.current?.songArtist ?? "", "playing": p.isPlaying]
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
