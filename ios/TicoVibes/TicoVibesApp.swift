import AVFoundation
import SwiftUI

@main
struct TicoVibesApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    init() {
        AudioPlayer.configureSession()
        _ = AudioPlayer.shared // registra los controles de la pantalla de bloqueo
        _ = DownloadManager.shared // retoma las descargas pendientes
        WatchLink.shared.start() // Apple Watch: control de la música
        AvisosManager.shared.setUp() // avisos al celular: pedidos que llegaron y episodios nuevos
        #if DEBUG
        ScreenshotMode.prepare()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .preferredColorScheme(.dark)
                .onOpenURL { url in Deeplink.handle(url) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, AppModel.shared.phase == .ready { Task { await AppModel.shared.refreshIfStale() } }
            if phase == .active, AppModel.shared.phase == .ready { Task { await AvisosManager.shared.start() } }
            if phase == .active, AppModel.shared.phase == .ready { Task { await IaExtras.shared.refresh() } } // extras con IA listos en el server
            if phase == .active, AppModel.shared.phase == .ready { JamClient.shared.refreshFriends() } // ¿un amigo está escuchando?
            if phase == .active { DownloadManager.shared.retryFailed() } // lo que no bajó se vuelve a intentar solo
            if phase == .background { AudioPlayer.shared.saveQueue() } // por dónde iba la música, para el play de los audífonos
        }
    }
}

/// ticovibes://ahora y ticovibes://tocar (widgets) y ticovibes://continuar (Siri).
enum Deeplink {
    @MainActor static func handle(_ url: URL) {
        switch url.host {
        case "ahora": if AudioPlayer.shared.current != nil { AppModel.shared.showNowPlaying = true }
        case "tocar": Recientes.play(url) // widget «Seguir escuchando»
        case "continuar": if let item = AppModel.shared.continueWatching.first { AppModel.shared.watching = item }
        default: break
        }
    }
}
