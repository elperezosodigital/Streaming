import BackgroundTasks
import Foundation
import UIKit
import UserNotifications

/// Avisos al celular: "ya llegó lo que pediste" y "episodio nuevo de una serie que sigues".
///
/// - Si el servidor tiene la llave de Apple (⚙ Bibliotecas → Avisos al celular), llegan al momento por
///   Apple (APNs): la app le pasa al servidor el token de este iPhone.
/// - Si no la tiene, la app revisa el buzón del servidor cuando iOS la deja correr en segundo plano
///   (BGAppRefreshTask, varias veces al día) y al abrirla, y muestra lo nuevo como notificación local.
/// Igual que en Android (Avisos.kt): mismas opciones en el perfil y mismos textos.
final class AvisosManager: NSObject, UNUserNotificationCenterDelegate {
    static let shared = AvisosManager()
    static let refreshTask = "cr.ticovibes.avisos"

    private let ud = UserDefaults.standard
    /// Último token que Apple le dio a este iPhone (texto hexadecimal).
    private var pushToken: String? {
        get { ud.string(forKey: "avisos.token") }
        set { ud.set(newValue, forKey: "avisos.token") }
    }
    /// Usuario al que se le registró el token (si cambia de usuario, se registra de nuevo).
    private var registeredFor: String? {
        get { ud.string(forKey: "avisos.user") }
        set { ud.set(newValue, forKey: "avisos.user") }
    }
    /// Hora (del servidor) del último aviso ya mostrado, por usuario.
    private func lastSeen(_ user: String) -> Double { ud.double(forKey: "avisos.since.\(user)") }
    private func setLastSeen(_ user: String, _ v: Double) { ud.set(v, forKey: "avisos.since.\(user)") }

    /// Se llama al arrancar la app (antes de que termine de abrir).
    func setUp() {
        UNUserNotificationCenter.current().delegate = self
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshTask, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            self.scheduleRefresh()
            let work = Task { await self.checkInbox(); task.setTaskCompleted(success: true) }
            task.expirationHandler = { work.cancel() }
        }
    }

    /// Con la sesión abierta: pedir permiso (solo la primera vez), registrar el iPhone con Apple y revisar el buzón.
    @MainActor func start() async {
        guard AppModel.shared.phase == .ready else { return }
        let center = UNUserNotificationCenter.current()
        var status = await center.notificationSettings().authorizationStatus
        if status == .notDetermined {
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
            status = await center.notificationSettings().authorizationStatus
        }
        guard status == .authorized || status == .provisional || status == .ephemeral else { return }
        UIApplication.shared.registerForRemoteNotifications()
        scheduleRefresh()
        await checkInbox()
    }

    func scheduleRefresh() {
        let req = BGAppRefreshTaskRequest(identifier: Self.refreshTask)
        req.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }

    // MARK: Token de Apple

    func gotToken(_ data: Data) {
        let hex = data.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in
            let app = AppModel.shared
            guard let user = app.user?.id else { return }
            if hex == pushToken && registeredFor == user { return }
            #if DEBUG
            let sandbox = true
            #else
            let sandbox = false
            #endif
            do {
                try await app.api.registerPush(token: hex, sandbox: sandbox, name: app.deviceName)
                pushToken = hex
                registeredFor = user
            } catch {
                // Servidor viejo sin avisos o sin conexión: se intenta otra vez la próxima vez que se abra.
            }
        }
    }

    /// Al cambiar de usuario: este iPhone deja de recibir los avisos de quien se va.
    @MainActor func forget(_ api: Api) {
        guard let t = pushToken else { return }
        registeredFor = nil
        Task { await api.forgetPush(token: t) }
    }

    // MARK: Buzón (cuando el servidor no tiene la llave de Apple)

    @MainActor func checkInbox() async {
        let app = AppModel.shared
        guard app.phase == .ready, let user = app.user?.id else { return }
        let since = lastSeen(user)
        var box = try? await app.api.avisos(since: since)
        if box == nil, await app.pickRoute() { box = try? await app.api.avisos(since: since) } // salió de la casa o volvió
        guard let box else { return }
        defer { setLastSeen(user, max(box.now, box.avisos.map(\.at).max() ?? 0)) }
        // Primera vez: no se muestra lo viejo. Con la llave de Apple ya llegaron por APNs.
        guard since > 0, box.iphone != true else { return }
        for a in box.avisos.sorted(by: { $0.at < $1.at }).suffix(5) { await showLocal(a) }
    }

    private func showLocal(_ a: Api.Aviso) async {
        let c = UNMutableNotificationContent()
        c.title = a.title
        c.body = a.body
        c.sound = .default
        c.threadIdentifier = a.kind
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "aviso-\(a.id)", content: c, trigger: nil))
    }

    // MARK: UNUserNotificationCenterDelegate

    /// Con la app abierta también se ve el aviso arriba.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        completionHandler()
    }
}

extension AppDelegate {
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        AvisosManager.shared.gotToken(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // Sin la capacidad de Push o sin internet: los avisos llegan igual por el buzón (BGAppRefreshTask).
    }
}
