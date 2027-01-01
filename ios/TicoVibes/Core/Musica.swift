import AVFoundation
import Foundation
import Observation
import UIKit

// Lo nuevo de la música (igual que la web y Android): seguir en otro aparato, fijados, carpetas, posponer y
// excluir, playlists inteligentes, letras traducidas, meta diaria y marcadores, resúmenes y la fiesta.

// MARK: Datos que manda el servidor (src/rutas-musica.js)

/// La fila de un aparato: canciones, cuál suena y por dónde iba.
struct CloudQueueState: Codable, Hashable {
    let deviceId: String?
    let device: String?
    let ids: [String]
    let index: Int
    let position: Double?
    let shuffled: Bool?
    let at: Double?
    let title: String?
    let artist: String?
    let count: Int?
}
struct CloudQueues: Codable { let cola: CloudQueueState?; let colas: [CloudQueueState]; let otroAparato: Bool? }

/// Algo fijado arriba en Música: playlist, album (clave de la web), artista o inteligente.
struct MusicPin: Codable, Hashable, Identifiable {
    let type: String
    let id: String
    let name: String
    var key: String { "\(type)|\(id)" }
}
struct PlaylistFolder: Codable, Hashable, Identifiable { let id: String; let name: String; let playlists: [String] }

/// Valor de una regla: texto, número, rango (dos números) o nada.
enum RuleValue: Codable, Hashable {
    case empty, text(String), number(Double), range(Double, Double)
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .empty }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .text(s) }
        else if let a = try? c.decode([Double].self), a.count == 2 { self = .range(a[0], a[1]) }
        else { self = .empty }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .empty: try c.encodeNil()
        case let .text(s): try c.encode(s)
        case let .number(n): try c.encode(n)
        case let .range(a, b): try c.encode([a, b])
        }
    }
    var json: Any {
        switch self {
        case .empty: return NSNull()
        case let .text(s): return s
        case let .number(n): return n
        case let .range(a, b): return [a, b]
        }
    }
    var label: String {
        switch self {
        case .empty: return ""
        case let .text(s): return s
        case let .number(n): return n.rounded() == n ? String(Int(n)) : String(n)
        case let .range(a, b): return "\(Int(a)) y \(Int(b))"
        }
    }
}
struct SmartRule: Codable, Hashable { var field: String; var op: String; var value: RuleValue }
struct SmartPlaylist: Codable, Hashable, Identifiable {
    let id: String
    var name: String
    var match: String
    var rules: [SmartRule]
    var sort: String
    var limit: Int
    var count: Int?
}
struct SmartOptions: Codable {
    struct Op: Codable, Hashable { let id: String; let label: String; let input: String }
    struct Field: Codable, Hashable { let id: String; let label: String; let ops: [Op] }
    struct Sort: Codable, Hashable { let id: String; let label: String }
    let fields: [Field]
    let sorts: [Sort]
    func text(_ r: SmartRule) -> String {
        let f = fields.first { $0.id == r.field }
        let op = f?.ops.first { $0.id == r.op }
        return [f?.label ?? r.field, op?.label ?? r.op, r.value.label].filter { !$0.isEmpty }.joined(separator: " ")
    }
}

struct ListenBookmark: Codable, Hashable, Identifiable {
    let id: String
    let key: String
    let t: Double
    let track: Int?
    var note: String?
    let title: String?
}
struct ListenGoal: Codable, Hashable {
    struct Day: Codable, Hashable { let date: String; let minutes: Int; let done: Bool }
    let goal: Int
    let today: Int
    let streak: Int
    let doneToday: Bool
    let week: [Day]
}

struct PeriodSong: Codable, Hashable, Identifiable { let id: String; let title: String; let artist: String?; let plays: Int }
struct PeriodGroup: Codable, Hashable { let name: String; let artist: String?; let plays: Int; let cover: String? }
struct PeriodSummary: Codable {
    struct Day: Codable, Hashable { let date: String; let minutes: Int }
    let kind: String
    let offset: Int
    let title: String
    let complete: Bool
    let minutes: Int
    let plays: Int
    let songs: Int
    let artists: Int
    let topSongs: [PeriodSong]
    let topArtists: [PeriodGroup]
    let topAlbums: [PeriodGroup]
    let days: [Day]
    let bestDay: Day?
}
struct OnThisDay: Codable {
    struct Year: Codable, Hashable { let year: Int; let ago: Int; let minutes: Int; let songs: [PeriodSong] }
    struct AlbumDay: Codable, Hashable { let album: String; let artist: String; let released: String; let years: Int; let cover: String; let songs: [String] }
    let date: String
    let years: [Year]
    let albums: [AlbumDay]
}
/// Traducción o pronunciación de una letra: una línea por cada línea de la letra.
struct LyricsExtra: Codable {
    let found: Bool?
    let lines: [String]?
    let to: String?
    let source: String?
    let cached: Bool?
    let lang: String?
    let kanji: Bool?
}

struct FiestaState: Codable {
    struct Singer: Codable, Hashable { let id: String?; let name: String }
    struct Reaction: Codable, Hashable { let n: Int; let emoji: String; let by: String? }
    let code: String
    var version: Int? = nil
    var ended: Bool? = nil
    var hostName: String? = nil
    var isHost: Bool? = nil
    var queue: [String]? = nil
    var index: Int? = nil
    var current: String? = nil
    var addedBy: [String: String]? = nil
    var limit: Int? = nil
    var reactions: [Reaction]? = nil
    var emojis: [String]? = nil
    var singer: Singer? = nil
    /// Por dónde recibe la tele la voz directa (sin pasar por el servidor). nil = la tele es la página web.
    struct Direct: Codable, Hashable { let hosts: [String]; let port: Int }
    var direct: Direct? = nil
    /// La llave de la voz directa: la reciben solo quien canta y la tele.
    var micKey: String? = nil
}
struct FiestaList: Codable {
    struct Open: Codable, Hashable { let code: String; let hostName: String }
    let mine: FiestaState?
    let open: [Open]
}

// MARK: Pedidos al servidor

extension Api {
    private struct MOk: Decodable { var ok: Bool? = nil }

    // Seguir en otro aparato
    func cloudQueues(device: String) async throws -> CloudQueues { try await get("/api/me/cola?aparato=\(device)") }
    func saveCloudQueue(_ body: [String: Any]) async throws { let _: CloudQueueState = try await send("/api/me/cola", method: "PUT", body: body) }
    func restoreCloudQueue(_ i: Int, device: String) async throws -> CloudQueueState {
        try await send("/api/me/cola/historial/\(i)", method: "POST", body: ["deviceId": device])
    }

    // Fijados y carpetas
    private struct Pins: Codable { let pins: [MusicPin] }
    private struct Folders: Codable { let folders: [PlaylistFolder] }
    func pins() async throws -> [MusicPin] { (try await get("/api/me/fijados") as Pins).pins }
    func togglePin(_ p: MusicPin) async throws -> [MusicPin] {
        (try await send("/api/me/fijados/alternar", method: "POST", body: ["type": p.type, "id": p.id, "name": p.name]) as Pins).pins
    }
    func folders() async throws -> [PlaylistFolder] { (try await get("/api/me/carpetas") as Folders).folders }
    func createFolder(_ name: String, playlists: [String] = []) async throws -> [PlaylistFolder] {
        (try await send("/api/me/carpetas", method: "POST", body: ["name": name, "playlists": playlists]) as Folders).folders
    }
    func changeFolder(_ id: String, name: String? = nil, playlists: [String]? = nil) async throws -> [PlaylistFolder] {
        var body: [String: Any] = [:]
        if let name { body["name"] = name }
        if let playlists { body["playlists"] = playlists }
        return (try await send("/api/me/carpetas/\(id)", method: "PUT", body: body) as Folders).folders
    }
    func deleteFolder(_ id: String) async throws -> [PlaylistFolder] { (try await send("/api/me/carpetas/\(id)", method: "DELETE", body: [:]) as Folders).folders }

    // Posponer, excluir y álbumes al azar
    struct Snoozed: Codable, Hashable { let id: String; let until: Double? }
    private struct SnoozedList: Codable { let songs: [Snoozed] }
    func snoozed() async throws -> [Snoozed] { (try await get("/api/me/pospuestas") as SnoozedList).songs }
    func snooze(_ id: String, days: Int = 30) async throws { let _: Snoozed = try await send("/api/me/pospuestas/\(id)", method: "POST", body: ["days": days]) }
    func unsnooze(_ id: String) async throws { let _: Snoozed = try await send("/api/me/pospuestas/\(id)", method: "DELETE", body: [:]) }
    func excludePlay(_ id: String) async throws { let _: MOk = try await send("/api/me/excluir/\(id)", method: "POST", body: [:]) }
    private struct Ids: Codable { let ids: [String] }
    func albumShuffle(mine: Bool) async throws -> [String] { (try await get("/api/me/albumes-aleatorio\(mine ? "?mia=1" : "")") as Ids).ids }

    // Playlists inteligentes
    private struct SmartList: Codable { let playlists: [SmartPlaylist] }
    struct SmartDetail: Codable { let playlist: SmartPlaylist; let songs: [String] }
    struct SmartTry: Codable { let count: Int }
    func smartOptions() async throws -> SmartOptions { try await get("/api/me/inteligentes/opciones") }
    func smartPlaylists() async throws -> [SmartPlaylist] { (try await get("/api/me/inteligentes") as SmartList).playlists }
    func smartPlaylist(_ id: String) async throws -> SmartDetail { try await get("/api/me/inteligentes/\(id)") }
    private func smartBody(_ p: SmartPlaylist) -> [String: Any] {
        ["name": p.name, "match": p.match, "sort": p.sort, "limit": p.limit,
         "rules": p.rules.map { ["field": $0.field, "op": $0.op, "value": $0.value.json] as [String: Any] }]
    }
    func saveSmart(_ p: SmartPlaylist, isNew: Bool) async throws -> SmartPlaylist {
        isNew ? try await send("/api/me/inteligentes", method: "POST", body: smartBody(p))
              : try await send("/api/me/inteligentes/\(p.id)", method: "PUT", body: smartBody(p))
    }
    func trySmart(_ p: SmartPlaylist) async throws -> Int { (try await send("/api/me/inteligentes/probar", method: "POST", body: smartBody(p)) as SmartTry).count }
    func deleteSmart(_ id: String) async throws { let _: MOk = try await send("/api/me/inteligentes/\(id)", method: "DELETE", body: [:]) }

    // Audiolibros y podcasts
    private struct Bookmarks: Codable { let bookmarks: [ListenBookmark] }
    func bookmarks(key: String? = nil) async throws -> [ListenBookmark] {
        (try await get("/api/me/marcadores\(key.map { "?key=\($0.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? $0)" } ?? "")") as Bookmarks).bookmarks
    }
    func addBookmark(key: String, t: Double, track: Int?, note: String, title: String) async throws -> ListenBookmark {
        var body: [String: Any] = ["key": key, "t": t, "note": note, "title": title]
        if let track { body["track"] = track }
        return try await send("/api/me/marcadores", method: "POST", body: body)
    }
    func editBookmark(_ id: String, note: String) async throws -> ListenBookmark { try await send("/api/me/marcadores/\(id)", method: "PUT", body: ["note": note]) }
    func deleteBookmark(_ id: String) async throws { let _: MOk = try await send("/api/me/marcadores/\(id)", method: "DELETE", body: [:]) }
    func listenGoal() async throws -> ListenGoal { try await get("/api/me/meta-escucha") }
    func setListenGoal(_ minutes: Int) async throws -> ListenGoal { try await send("/api/me/meta-escucha", method: "PUT", body: ["minutes": minutes]) }
    struct FeedAuto: Codable { let id: String; let auto: Bool?; let downloaded: [String]? }
    private struct FeedAutos: Codable { let podcasts: [FeedAuto] }
    func podcastAutos() async throws -> [FeedAuto] { (try await get("/api/me/podcasts") as FeedAutos).podcasts }
    func setPodcastAuto(_ id: String, _ on: Bool) async throws { let _: MOk = try await send("/api/me/podcasts/\(id)/auto", method: "PUT", body: ["auto": on]) }

    // Resúmenes
    func periodSummary(kind: String, back: Int) async throws -> PeriodSummary { try await get("/api/me/resumen/periodo?tipo=\(kind)&atras=\(back)") }
    func onThisDay() async throws -> OnThisDay { try await get("/api/me/un-dia-como-hoy") }

    // Letras
    func lyricsTranslation(_ id: String) async throws -> LyricsExtra { try await get("/api/lyrics/\(id)/traduccion") }
    func lyricsPronunciation(_ id: String) async throws -> LyricsExtra { try await get("/api/lyrics/\(id)/pronunciacion") }

    // Fiesta
    func fiestas() async throws -> FiestaList { try await get("/api/fiesta") }
    func fiestaJoin(_ code: String, key: String? = nil) async throws -> FiestaState {
        try await send("/api/fiesta/\(code)/unirse", method: "POST", body: key.map { ["k": $0] } ?? [:])
    }
    func fiestaWait(_ code: String, version: Int) async throws -> FiestaState { try await get("/api/fiesta/\(code)?v=\(version)") }
    func fiestaAdd(_ code: String, id: String) async throws -> FiestaState { try await send("/api/fiesta/\(code)/cola", method: "POST", body: ["id": id]) }
    func fiestaRemove(_ code: String, index: Int) async throws -> FiestaState { try await send("/api/fiesta/\(code)/quitar", method: "POST", body: ["index": index]) }
    func fiestaReact(_ code: String, _ emoji: String) async throws { let _: MOk = try await send("/api/fiesta/\(code)/reaccion", method: "POST", body: ["emoji": emoji]) }
    func fiestaLeave(_ code: String) async { let _: MOk? = try? await send("/api/fiesta/\(code)/salir", method: "POST", body: [:]) }
    /// Tomar o soltar el micrófono. Con `key` (la que dio al tomarlo) solo avisa que sigue cantando.
    @discardableResult
    func fiestaMic(_ code: String, on: Bool, key: String? = nil) async throws -> FiestaState {
        var body: [String: Any] = ["on": on]
        if let key { body["key"] = key }
        return try await send("/api/fiesta/\(code)/microfono", method: "POST", body: body)
    }
    func fiestaMicChunk(_ code: String, _ pcm: Data) async throws {
        _ = try await raw("/api/fiesta/\(code)/mic", method: "POST", body: pcm, contentType: "application/octet-stream")
    }
}

// MARK: Seguir escuchando en otro aparato

/// Cada tanto (y al pausar) se guarda en el servidor la fila, la canción y el minuto. Al abrir Música en otro
/// aparato sale «Seguir donde ibas en …».
@MainActor
@Observable
final class CloudQueue {
    static let shared = CloudQueue()
    /// La fila de otro aparato que se ofrece seguir (nil = nada que ofrecer).
    var offer: CloudQueueState?
    @ObservationIgnored private var lastPush = Date.distantPast
    @ObservationIgnored private var lastSig = ""
    @ObservationIgnored private var resumeTask: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    var resuming = false
    var resumeError: String?

    private func current(_ client: Api, _ epoch: Int) -> Bool {
        let app = AppModel.shared
        return generation == epoch && app.api.baseURL == client.baseURL && app.api.token == client.token
    }

    func reset() {
        generation &+= 1
        resumeTask?.cancel(); resumeTask = nil
        resuming = false; resumeError = nil; offer = nil
        lastPush = .distantPast; lastSig = ""
    }

    let deviceId: String = {
        if let id = UserDefaults.standard.string(forKey: "cloudDeviceId") { return id }
        let id = UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16).lowercased()
        UserDefaults.standard.set(id, forKey: "cloudDeviceId")
        return id
    }()
    var deviceLabel: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone" }

    func push(force: Bool) {
        let p = AudioPlayer.shared
        guard AppModel.shared.user != nil, let cur = p.current, cur.isAudio else { return }
        let songs = p.queue.filter(\.isAudio)
        let ids = songs.map(\.id)
        let idx = ids.firstIndex(of: cur.id) ?? 0
        let sig = "\(ids.count):\(cur.id)"
        if !force && sig == lastSig && Date().timeIntervalSince(lastPush) < 30 { return }
        lastSig = sig
        lastPush = Date()
        let body: [String: Any] = ["deviceId": deviceId, "device": deviceLabel, "ids": ids, "index": idx,
                                   "position": p.position, "shuffled": p.shuffled, "playing": p.isPlaying]
        let client = AppModel.shared.api, epoch = generation
        Task {
            guard current(client, epoch) else { return }
            try? await client.saveCloudQueue(body)
        }
    }

    private var seenKey: String {
        "cloudQueueSeen_" + (AppModel.shared.user?.id ?? "")
    }

    func check() async {
        let client = AppModel.shared.api, epoch = generation
        guard AudioPlayer.shared.current == nil else { offer = nil; return }
        let result = try? await client.cloudQueues(device: deviceId)
        guard !Task.isCancelled, current(client, epoch), AudioPlayer.shared.current == nil else { return }
        guard let r = result, r.otroAparato == true, let c = r.cola else { offer = nil; return }
        offer = UserDefaults.standard.double(forKey: seenKey) == (c.at ?? 0) ? nil : c
    }
    func dismiss() {
        resumeTask?.cancel(); resumeTask = nil
        resuming = false; resumeError = nil
        if let at = offer?.at { UserDefaults.standard.set(at, forKey: seenKey) }
        offer = nil
    }
    func resume(_ c: CloudQueueState) {
        let app = AppModel.shared, client = app.api, epoch = generation
        let player = AudioPlayer.shared
        let previous = player.current?.id
        let previousQueue = player.queue.map(\.id)
        let local = c.ids.compactMap { app.library.item($0) }.filter(\.isAudio)
        resumeTask?.cancel()
        offer = c; resumeError = nil; resuming = true
        resumeTask = Task {
            defer { if !Task.isCancelled && current(client, epoch) { resuming = false } }
            do {
                let songs: [MediaItem]
                if local.map(\.id) == c.ids { songs = local }
                else {
                    do { songs = try await client.catalogDetails(c.ids).filter(\.isAudio) }
                    catch CatalogPageError.legacy { songs = local }
                    catch ApiError.offline { songs = local }
                }
                try Task.checkCancellation()
                guard current(client, epoch), player.current?.id == previous,
                      player.queue.map(\.id) == previousQueue else { return }
                guard !songs.isEmpty else { throw ApiError.notFound }
                let want = c.ids.indices.contains(c.index) ? c.ids[c.index] : c.ids.first
                guard let start = songs.firstIndex(where: { $0.id == want }) else { throw ApiError.notFound }
                offer = nil
                player.play(songs, startAt: start)
                if let pos = c.position, pos > 3 { player.seek(to: pos) }
                push(force: true)
            } catch {
                if !Task.isCancelled, current(client, epoch) { resumeError = error.localizedDescription }
            }
        }
    }
}

// MARK: Fijados, carpetas, inteligentes y metas (lo que se ve en varias pantallas)

@MainActor
@Observable
final class MusicaStore {
    static let shared = MusicaStore()
    var pins: [MusicPin] = []
    var folders: [PlaylistFolder] = []
    var smart: [SmartPlaylist] = []
    var smartOptions: SmartOptions?
    var error: String?
    private var api: Api { AppModel.shared.api }
    @ObservationIgnored private var generation = 0

    func reset() {
        generation &+= 1
        pins = []; folders = []; smart = []; smartOptions = nil; error = nil
    }

    private func current(_ client: Api, _ epoch: Int) -> Bool {
        !Task.isCancelled && generation == epoch && api.baseURL == client.baseURL && api.token == client.token
    }

    func loadPins() async {
        let client = api, epoch = generation
        if let p = try? await client.pins(), current(client, epoch) { pins = p }
    }
    func loadFolders() async {
        let client = api, epoch = generation
        if let f = try? await client.folders(), current(client, epoch) { folders = f }
    }
    func loadSmart() async {
        let client = api, epoch = generation
        if let s = try? await client.smartPlaylists(), current(client, epoch) { smart = s }
        guard current(client, epoch) else { return }
        if smartOptions == nil, let options = try? await client.smartOptions(), current(client, epoch) { smartOptions = options }
    }
    func isPinned(_ p: MusicPin) -> Bool { pins.contains { $0.key == p.key } }
    func togglePin(_ p: MusicPin) async {
        let client = api, epoch = generation
        do {
            let rows = try await client.togglePin(p)
            if current(client, epoch) { pins = rows }
        } catch { if current(client, epoch) { self.error = error.localizedDescription } }
    }
    func folder(of playlistId: String) -> PlaylistFolder? { folders.first { $0.playlists.contains(playlistId) } }
    /// Mueve una playlist a una carpeta (nil = sin carpeta).
    func move(_ playlistId: String, to folder: PlaylistFolder?) async {
        let client = api, epoch = generation
        do {
            let rows: [PlaylistFolder]
            if let folder { rows = try await client.changeFolder(folder.id, playlists: folder.playlists.filter { $0 != playlistId } + [playlistId]) }
            else if let cur = self.folder(of: playlistId) { rows = try await client.changeFolder(cur.id, playlists: cur.playlists.filter { $0 != playlistId }) }
            else { return }
            if current(client, epoch) { folders = rows }
        } catch { if current(client, epoch) { self.error = error.localizedDescription } }
    }
    func createFolder(_ name: String, with playlistId: String? = nil) async {
        let client = api, epoch = generation
        do {
            let rows = try await client.createFolder(name, playlists: playlistId.map { [$0] } ?? [])
            if current(client, epoch) { folders = rows }
        } catch { if current(client, epoch) { self.error = error.localizedDescription } }
    }
}

// MARK: Capítulos de los audiolibros (para «al terminar el capítulo»)

extension Listen {
    /// Dónde termina el capítulo que suena, en libros de un solo archivo con capítulos adentro. nil = no hay.
    func chapterEnd(_ item: MediaItem?, at position: Double, duration: Double) -> Double? {
        guard let item, item.isListen, let chs = chapters[item.id], chs.count > 1 else { return nil }
        if let next = chs.first(where: { $0.start > position + 1 }) { return next.start }
        return duration > 0 ? duration : nil
    }
}
