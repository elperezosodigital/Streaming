import Foundation
import Network
import Observation
import UIKit

/// Índice de archivos guardados en el aparato, seguro para usar desde cualquier hilo
/// (lo consulta `Api` para reproducir desde el archivo local cuando existe).
final class LocalFiles: @unchecked Sendable {
    static let shared = LocalFiles()
    private let lock = NSLock()
    private var media: [String: URL] = [:]
    private var art: Set<String> = []
    private var subs: [String: [Int: URL]] = [:]

    static var root: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Descargas", isDirectory: true)
        if !FileManager.default.fileExists(atPath: dir.path) {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            var v = URLResourceValues()
            v.isExcludedFromBackup = true // no llenar iCloud con películas
            var d = dir
            try? d.setResourceValues(v)
        }
        return dir
    }

    static func artURL(_ id: String) -> URL { root.appendingPathComponent("art-\(id).jpg") }
    static func subURL(_ id: String, _ n: Int) -> URL { root.appendingPathComponent("sub-\(id)-\(n).vtt") }

    func file(for id: String) -> URL? { lock.withLock { media[id] } }
    func hasArt(_ id: String) -> Bool { lock.withLock { art.contains(id) } }
    func subtitle(_ id: String, _ n: Int) -> URL? { lock.withLock { subs[id]?[n] } }

    func setFile(_ url: URL?, for id: String) { lock.withLock { media[id] = url } }
    func addArt(_ id: String) { lock.withLock { _ = art.insert(id) } }
    func setSubtitle(_ url: URL, _ id: String, _ n: Int) { lock.withLock { subs[id, default: [:]][n] = url } }
    func removeSubtitles(_ id: String) { lock.withLock { subs[id] = nil } }

    /// Lee lo que ya hay en la carpeta (al abrir la app).
    func scan() {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: Self.root.path)) ?? []
        lock.withLock {
            for n in names {
                if n.hasPrefix("art-") { art.insert(String(n.dropFirst(4).prefix(16))) }
                if n.hasPrefix("sub-") {
                    let parts = n.dropFirst(4).replacingOccurrences(of: ".vtt", with: "").split(separator: "-")
                    if parts.count == 2, let i = Int(parts[1]) { subs[String(parts[0]), default: [:]][i] = Self.root.appendingPathComponent(n) }
                }
            }
        }
    }
}

/// Una descarga guardada (o en camino).
struct DownloadRecord: Codable, Identifiable {
    var item: MediaItem
    var quality: String
    var fileName: String?
    var size: Int64
    var date: Date
    var id: String { item.id }
}

enum DownloadState: Equatable {
    case preparing(Double)   // el servidor está convirtiendo
    case downloading(Double)
    case done
    case failed(String)
}

/// Descargas para ver y oír sin conexión. Las transferencias siguen con la app cerrada (URLSession en segundo plano).
@MainActor
@Observable
final class DownloadManager: NSObject {
    static let shared = DownloadManager()
    static let sessionId = "cr.ticovibes.descargas"

    private(set) var records: [String: DownloadRecord] = [:]
    private(set) var states: [String: DownloadState] = [:]
    var allowCellular: Bool { didSet { UserDefaults.standard.set(allowCellular, forKey: "dlCellular") } }
    var defaultQuality: VideoQuality { didSet { UserDefaults.standard.set(defaultQuality.rawValue, forKey: "dlQuality") } }
    /// Descargas inteligentes (como Netflix): al terminar un episodio descargado se borra y baja el siguiente.
    var smart: Bool { didSet { UserDefaults.standard.set(smart, forKey: "dlSmart") } }

    @ObservationIgnored var backgroundCompletion: (() -> Void)?
    @ObservationIgnored private lazy var session: URLSession = {
        let c = URLSessionConfiguration.background(withIdentifier: Self.sessionId)
        c.sessionSendsLaunchEvents = true
        c.isDiscretionary = false
        c.allowsExpensiveNetworkAccess = true
        return URLSession(configuration: c, delegate: SessionDelegate.shared, delegateQueue: nil)
    }()
    @ObservationIgnored private var pollers: [String: Task<Void, Never>] = [:]
    /// Reintento automático de lo que falló.
    @ObservationIgnored private var retryTask: Task<Void, Never>?
    /// Intentos seguidos sin que nada baje: alarga la espera (20 s, 1 min, 3 min, 10 min, 15 min).
    @ObservationIgnored private var rounds = 0
    private static let retryDelays: [Double] = [20, 60, 180, 600, 900]
    @ObservationIgnored private let pathMonitor = NWPathMonitor()

    private static var indexURL: URL { LocalFiles.root.appendingPathComponent("descargas.json") }

    private override init() {
        allowCellular = UserDefaults.standard.bool(forKey: "dlCellular")
        defaultQuality = VideoQuality(rawValue: UserDefaults.standard.string(forKey: "dlQuality") ?? "") ?? .q1080
        smart = UserDefaults.standard.object(forKey: "dlSmart") as? Bool ?? true
        super.init()
        LocalFiles.shared.scan()
        if let data = try? Data(contentsOf: Self.indexURL),
           let list = try? JSONDecoder().decode([DownloadRecord].self, from: data) {
            for r in list {
                records[r.id] = r
                if let f = r.fileName, FileManager.default.fileExists(atPath: LocalFiles.root.appendingPathComponent(f).path) {
                    LocalFiles.shared.setFile(LocalFiles.root.appendingPathComponent(f), for: r.id)
                    states[r.id] = .done
                } else {
                    states[r.id] = .failed("Se interrumpió")
                }
            }
        }
        // Las transferencias que siguen vivas en segundo plano vuelven a mostrar su progreso.
        session.getAllTasks { tasks in
            let ids = tasks.compactMap { $0.taskDescription?.components(separatedBy: "|").first }
            Task { @MainActor in
                for id in ids { self.states[id] = .downloading(0) }
                // Lo que se cortó cuando la app se cerró vuelve a bajar solo.
                self.scheduleRetry(after: 3)
            }
        }
        // Al volver la conexión (o pasar de datos a wifi), reintentar enseguida.
        pathMonitor.pathUpdateHandler = { path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in
                let mgr = DownloadManager.shared
                mgr.rounds = 0
                mgr.scheduleRetry(after: 3)
            }
        }
        pathMonitor.start(queue: DispatchQueue(label: "cr.ticovibes.descargas.red"))
    }

    // MARK: Consultas

    func state(_ id: String) -> DownloadState? { states[id] }
    func isDownloaded(_ id: String) -> Bool { states[id] == .done }

    var done: [DownloadRecord] { records.values.filter { states[$0.id] == .done }.sorted { $0.date > $1.date } }
    var active: [DownloadRecord] { records.values.filter { states[$0.id] != .done }.sorted { $0.date > $1.date } }
    var usedBytes: Int64 { done.reduce(0) { $0 + $1.size } }

    static var freeBytes: Int64 {
        let v = try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return v?.volumeAvailableCapacityForImportantUsage ?? 0
    }

    // MARK: Descargar

    /// Se terminó de ver un episodio: si estaba descargado, se borra y se baja el siguiente
    /// en la misma calidad (si hay uno y no está ya en el aparato).
    func episodeFinished(_ item: MediaItem) {
        guard smart, item.isEpisode, isDownloaded(item.id), let rec = records[item.id] else { return }
        let quality = rec.quality
        remove(item.id)
        guard let sid = item.showId else { return }
        pendingNext[item.id] = [sid, quality]
        Task { await downloadPendingNext() }
    }

    /// Episodios terminados cuyo siguiente falta pedir (episodio -> [serie, calidad]). Se guarda por si se terminó sin conexión.
    private var pendingNext: [String: [String]] {
        get { UserDefaults.standard.dictionary(forKey: "dlPendingNext") as? [String: [String]] ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: "dlPendingNext") }
    }

    /// Con el arranque liviano la serie puede no estar cargada: se pide y, si no hay red, se intenta en la próxima carga.
    func downloadPendingNext() async {
        for (id, data) in pendingNext where data.count == 2 {
            do {
                let show = try await AppModel.shared.loadShow(data[0])
                guard pendingNext.removeValue(forKey: id) != nil else { continue } // otra llamada ya lo hizo
                guard let i = show.episodes.firstIndex(where: { $0.id == id }), i + 1 < show.episodes.count else { continue }
                let next = show.episodes[i + 1]
                if states[next.id] == nil { download(next, quality: VideoQuality(rawValue: data[1]) ?? defaultQuality) }
            } catch ApiError.notFound {
                pendingNext[id] = nil // la serie ya no está
            } catch {}
        }
    }

    func download(_ items: [MediaItem], quality: VideoQuality? = nil) {
        for item in items {
            switch states[item.id] {
            case nil, .failed: download(item, quality: quality ?? defaultQuality)
            default: continue
            }
        }
    }

    func download(_ item: MediaItem, quality: VideoQuality, since date: Date = Date()) {
        let api = AppModel.shared.api
        let q = item.isAudio ? "audio" : quality.rawValue
        records[item.id] = DownloadRecord(item: item, quality: q, fileName: nil, size: 0, date: date)
        save()
        saveExtras(item, api: api)
        if item.isAudio {
            start(item, url: api.remoteAudioURL(item), quality: q)
        } else if quality == .original && item.playsDirectly {
            start(item, url: api.url("/stream/\(item.id)"), quality: q)
        } else {
            states[item.id] = .preparing(0)
            pollers[item.id]?.cancel()
            pollers[item.id] = Task { await self.prepare(item, quality: q) }
        }
    }

    /// Le pide al servidor la versión MP4 y espera a que esté lista.
    /// Si el usuario cancela a medio camino, no vuelve a aparecer ni arranca la transferencia.
    private func prepare(_ item: MediaItem, quality q: String) async {
        let api = AppModel.shared.api
        do {
            var status = try await api.prepareDownload(item.id, quality: q)
            while !status.ready {
                if gone(item.id) { return }
                if let e = status.error { throw ApiError.server(500, e) }
                states[item.id] = .preparing(status.progress ?? 0)
                try await Task.sleep(for: .seconds(4))
                status = try await api.downloadStatus(item.id, quality: q)
            }
            if gone(item.id) { return }
            pollers[item.id] = nil
            start(item, url: api.url("/download/\(item.id)", [URLQueryItem(name: "q", value: q)]), quality: q)
        } catch {
            if gone(item.id) { return } // al cancelar, la consulta en curso falla: no es un error
            pollers[item.id] = nil
            if case ApiError.notFound = error {
                states[item.id] = .failed("Tu servidor necesita actualizarse para descargar películas.")
            } else {
                states[item.id] = .failed((error as? ApiError)?.errorDescription ?? error.localizedDescription)
            }
            failedOne()
        }
    }

    // MARK: Reintentos automáticos

    /// Vuelve a pedir todo lo que falló, en la misma calidad (lo llama la app al abrirse,
    /// al volver la conexión y un rato después de cada fallo).
    func retryFailed() {
        retryTask?.cancel()
        retryTask = nil
        let failed = records.values.filter { if case .failed? = states[$0.id] { return true } else { return false } }
        guard !failed.isEmpty else { return }
        // Todavía sin sesión (la app está arrancando): probar de nuevo en un rato.
        guard AppModel.shared.phase == .ready else { scheduleRetry(after: 10); return }
        for r in failed {
            download(r.item, quality: VideoQuality(rawValue: r.quality) ?? defaultQuality, since: r.date)
        }
    }

    /// Programa un reintento (reemplaza el que hubiera).
    fileprivate func scheduleRetry(after seconds: Double) {
        retryTask?.cancel()
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self?.retryFailed()
        }
    }

    /// Algo falló: otro intento más tarde. Si fallan varias juntas (un álbum), cuenta como un solo intento.
    private func failedOne() {
        guard retryTask == nil else { return }
        let wait = Self.retryDelays[min(rounds, Self.retryDelays.count - 1)]
        rounds += 1
        scheduleRetry(after: wait)
    }

    /// El usuario la canceló (o la borró) mientras se preparaba.
    private func gone(_ id: String) -> Bool { Task.isCancelled || records[id] == nil }

    private func start(_ item: MediaItem, url: URL, quality: String) {
        guard records[item.id] != nil else { return }
        var req = URLRequest(url: url)
        req.allowsCellularAccess = item.isAudio || allowCellular
        let task = session.downloadTask(with: req)
        task.taskDescription = "\(item.id)|\(quality)"
        states[item.id] = .downloading(0)
        task.resume()
    }

    /// Carátula, póster de la serie y subtítulos, para verse bien sin conexión.
    private func saveExtras(_ item: MediaItem, api: Api) {
        var arts = [item.id]
        if let sid = item.showId { arts.append(sid) }
        let subs = item.subtitles?.count ?? 0
        Task.detached {
            for id in arts where !LocalFiles.shared.hasArt(id) {
                if let (data, resp) = try? await URLSession.shared.data(from: api.url("/art/\(id)")),
                   (resp as? HTTPURLResponse)?.statusCode == 200 {
                    try? data.write(to: LocalFiles.artURL(id), options: .atomic)
                    LocalFiles.shared.addArt(id)
                }
            }
            for n in 0..<subs {
                if let (data, resp) = try? await URLSession.shared.data(from: api.url("/api/subs/\(item.id)/\(n)")),
                   (resp as? HTTPURLResponse)?.statusCode == 200 {
                    let u = LocalFiles.subURL(item.id, n)
                    try? data.write(to: u, options: .atomic)
                    LocalFiles.shared.setSubtitle(u, item.id, n)
                }
            }
        }
    }

    // MARK: Borrar

    /// Detiene una descarga en camino (o borra una ya guardada).
    func remove(_ id: String) {
        // Si la PC la estaba preparando, que deje de convertir.
        if case .preparing? = states[id], let q = records[id]?.quality {
            let api = AppModel.shared.api
            Task { await api.cancelDownload(id, quality: q) }
        }
        pollers[id]?.cancel()
        pollers[id] = nil
        session.getAllTasks { tasks in tasks.filter { $0.taskDescription?.hasPrefix("\(id)|") == true }.forEach { $0.cancel() } }
        if let f = records[id]?.fileName { try? FileManager.default.removeItem(at: LocalFiles.root.appendingPathComponent(f)) }
        let subs = records[id]?.item.subtitles?.count ?? 0
        for n in 0..<subs { try? FileManager.default.removeItem(at: LocalFiles.subURL(id, n)) }
        LocalFiles.shared.removeSubtitles(id)
        LocalFiles.shared.setFile(nil, for: id)
        records[id] = nil
        states[id] = nil
        save()
    }

    func removeAll() { for id in Array(records.keys) { remove(id) } }

    /// Detiene lo que va en camino de una lista (álbum, temporada); lo ya descargado se queda.
    func stop(_ items: [MediaItem]) {
        stop(ids: items.map(\.id))
    }
    func stop(ids: [String]) { for id in ids where isActive(id) { remove(id) } }

    func isActive(_ id: String) -> Bool {
        switch states[id] { case .preparing?, .downloading?: return true; default: return false }
    }

    // MARK: Eventos de la sesión

    fileprivate func progress(_ id: String, _ fraction: Double) {
        if records[id] != nil { states[id] = .downloading(fraction) }
    }

    fileprivate func finished(_ id: String, file: URL?, size: Int64, error: String?) {
        guard var r = records[id] else {
            if let file { try? FileManager.default.removeItem(at: file) }
            return
        }
        if let file {
            r.fileName = file.lastPathComponent
            r.size = size
            records[id] = r
            LocalFiles.shared.setFile(file, for: id)
            states[id] = .done
            rounds = 0
        } else {
            states[id] = .failed(error ?? "No se pudo descargar")
            failedOne()
        }
        save()
    }

    fileprivate func extFor(_ id: String) -> String {
        guard let item = records[id]?.item else { return "mp4" }
        if item.isAudio { return item.playsDirectly ? (item.ext ?? "m4a") : "m4a" }
        return "mp4"
    }

    private func save() {
        if let data = try? JSONEncoder().encode(Array(records.values)) { try? data.write(to: Self.indexURL, options: .atomic) }
    }
}

/// Recibe los eventos de URLSession (en su propio hilo) y se los pasa al gestor.
final class SessionDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    static let shared = SessionDelegate()

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData _: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let id = downloadTask.taskDescription?.components(separatedBy: "|").first, totalBytesExpectedToWrite > 0 else { return }
        let f = Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)
        Task { @MainActor in DownloadManager.shared.progress(id, f) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let id = downloadTask.taskDescription?.components(separatedBy: "|").first else { return }
        let code = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            var msg = "El servidor respondió \(code)"
            if let data = try? Data(contentsOf: location),
               let e = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String { msg = e }
            Task { @MainActor in DownloadManager.shared.finished(id, file: nil, size: 0, error: msg) }
            return
        }
        // Hay que mover el archivo antes de salir de esta función.
        let tmp = LocalFiles.root.appendingPathComponent("\(id).part")
        try? FileManager.default.removeItem(at: tmp)
        do { try FileManager.default.moveItem(at: location, to: tmp) } catch {
            Task { @MainActor in DownloadManager.shared.finished(id, file: nil, size: 0, error: error.localizedDescription) }
            return
        }
        let size = (try? FileManager.default.attributesOfItem(atPath: tmp.path)[.size] as? Int64) ?? 0
        Task { @MainActor in
            let dest = LocalFiles.root.appendingPathComponent("\(id).\(DownloadManager.shared.extFor(id))")
            try? FileManager.default.removeItem(at: dest)
            try? FileManager.default.moveItem(at: tmp, to: dest)
            DownloadManager.shared.finished(id, file: dest, size: size, error: nil)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error, let id = task.taskDescription?.components(separatedBy: "|").first else { return }
        if (error as NSError).code == NSURLErrorCancelled { return }
        let msg = error.localizedDescription
        Task { @MainActor in DownloadManager.shared.finished(id, file: nil, size: 0, error: msg) }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        Task { @MainActor in
            DownloadManager.shared.backgroundCompletion?()
            DownloadManager.shared.backgroundCompletion = nil
        }
    }
}

/// Para que las descargas terminen con la app cerrada.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        Task { @MainActor in
            DownloadManager.shared.backgroundCompletion = completionHandler
            _ = DownloadManager.shared // vuelve a conectar la sesión
        }
    }
}

func bytesText(_ b: Int64) -> String { ByteCountFormatter.string(fromByteCount: b, countStyle: .file) }
