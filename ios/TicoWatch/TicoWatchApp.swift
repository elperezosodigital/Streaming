import SwiftUI
import WatchConnectivity
import WatchKit

/// TicoVibes en el Apple Watch: control remoto de la música que suena en el iPhone
/// (canción, artista, carátula, play/pausa, siguiente, anterior y volumen con la corona).
@main
struct TicoWatchApp: App {
    var body: some Scene {
        WindowGroup { NowPlayingWatch() }
    }
}

@MainActor
@Observable
final class PhoneLink: NSObject, WCSessionDelegate {
    static let shared = PhoneLink()
    var title = ""
    var artist = ""
    var playing = false
    var art: UIImage?
    var reachable = false

    override init() {
        super.init()
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func send(_ command: String) {
        guard WCSession.default.activationState == .activated else { return }
        if command == "toggle" { playing.toggle() } // se ve al instante; el iPhone confirma
        WCSession.default.sendMessage(["command": command], replyHandler: nil) { _ in
            // Sin conexión directa: queda en fila y el iPhone lo hace al despertar.
            WCSession.default.transferUserInfo(["command": command])
        }
    }

    private func apply(_ c: [String: Any]) {
        title = c["title"] as? String ?? ""
        artist = c["artist"] as? String ?? ""
        playing = c["playing"] as? Bool ?? false
        if let data = c["art"] as? Data { art = UIImage(data: data) } else if c["art"] == nil, title.isEmpty { art = nil }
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
}

struct NowPlayingWatch: View {
    @State private var link = PhoneLink.shared
    var body: some View {
        VStack(spacing: 6) {
            Group {
                if let art = link.art { Image(uiImage: art).resizable().scaledToFill() }
                else { Image(systemName: "music.note").font(.title).foregroundStyle(.secondary) }
            }
            .frame(width: 64, height: 64)
            .background(Color.gray.opacity(0.25))
            .clipShape(RoundedRectangle(cornerRadius: 8))
            Text(link.title.isEmpty ? "Nada sonando" : link.title).font(.headline).lineLimit(1)
            Text(link.title.isEmpty ? "Ponga música en el iPhone" : link.artist).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            HStack(spacing: 14) {
                Button { link.send("previous") } label: { Image(systemName: "backward.fill") }
                Button { link.send("toggle") } label: { Image(systemName: link.playing ? "pause.fill" : "play.fill").font(.title2) }
                Button { link.send("next") } label: { Image(systemName: "forward.fill") }
            }
            .buttonStyle(.plain)
            .padding(.top, 4)
            // Volumen del iPhone con la corona (como la app Reproduciendo de Apple).
            VolumeView().frame(height: 24)
        }
        .padding(.horizontal)
    }
}

/// El control de volumen del sistema responde a la corona digital.
struct VolumeView: WKInterfaceObjectRepresentable {
    func makeWKInterfaceObject(context: Context) -> WKInterfaceVolumeControl { WKInterfaceVolumeControl(origin: .companion) }
    func updateWKInterfaceObject(_ obj: WKInterfaceVolumeControl, context: Context) {}
}
