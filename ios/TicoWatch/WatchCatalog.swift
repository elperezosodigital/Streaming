import Foundation

// Lo que el reloj sabe de la música, sin pantallas ni red: se prueba con scripts/test-watch-catalog.sh.

struct WSong: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let t: String
    let a: String
    let d: Double?
    let q: String?
    /// Extensión del original cuando el reloj lo puede sonar tal cual (mp3/aac): sin esperar a que el servidor lo convierta.
    let o: String?
}

/// Una lista para el reloj. El índice liviano trae solo los ids (`ids`); un servidor anterior, las canciones enteras.
struct WList: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let name: String
    let sub: String
    var songs: [WSong] = []
    var ids: [String] = []

    init(id: String, name: String, sub: String, songs: [WSong] = [], ids: [String] = []) {
        self.id = id; self.name = name; self.sub = sub; self.songs = songs; self.ids = ids
    }
    enum CodingKeys: String, CodingKey { case id, name, sub, songs, ids }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        sub = try c.decodeIfPresent(String.self, forKey: .sub) ?? ""
        songs = try c.decodeIfPresent([WSong].self, forKey: .songs) ?? []
        ids = try c.decodeIfPresent([String].self, forKey: .ids) ?? []
    }
}

struct WCatalog: Codable, Sendable {
    /// 2 = índice liviano: los álbumes y las canciones se piden por páginas al servidor.
    var v: Int?
    var lists: [WList]
    var albums: [WList]
    var scope: String?
    var isLight: Bool { (v ?? 1) >= 2 }
}

/// De quién es el catálogo que se muestra. El contexto (sesión) y el archivo (catálogo) llegan del iPhone sin orden
/// garantizado: un catálogo solo se acepta si su huella es la de la sesión actual; si no, espera a que llegue la suya.
struct WatchSession {
    private(set) var scope: String?
    private(set) var catalog: WCatalog?
    private var pending: (catalog: WCatalog, data: Data)?

    init(scope: String?) { self.scope = scope }

    /// La copia guardada en el reloj. Falso si es de otra sesión o ya llegó una más nueva.
    mutating func restore(_ saved: WCatalog) -> Bool {
        guard catalog == nil, let scope, saved.scope == scope else { return false }
        catalog = saved
        return true
    }

    /// Cambió la sesión (nil = se cerró). Devuelve los bytes por guardar si ya esperaba el catálogo de esta sesión.
    mutating func change(to new: String?) -> Data? {
        guard new != scope else { return nil }
        scope = new
        catalog = nil
        let waiting = pending
        pending = nil
        guard let waiting, let new, waiting.catalog.scope == new else { return nil }
        catalog = waiting.catalog
        return waiting.data
    }

    /// Llegó un catálogo. Verdadero si es de esta sesión y hay que guardarlo.
    mutating func receive(_ c: WCatalog, data: Data) -> Bool {
        guard let from = c.scope, !from.isEmpty else { return false }
        guard from == scope else { pending = (c, data); return false }
        pending = nil
        catalog = c
        return true
    }
}

/// Qué es cada archivo descargado, para oírlo y verlo sin internet aunque el catálogo ya no traiga canciones.
/// Es por sesión: otra persona en el mismo reloj no ve lo de la anterior, pero nunca se borra audio por eso.
struct WatchDownloadIndex: Codable {
    private(set) var songs: [String: WSong] = [:]
    private(set) var order: [String] = []
    private(set) var scopes: [String: Set<String>] = [:]

    /// Falso si no cambió nada (no hace falta guardar).
    mutating func add(_ new: [WSong], scope: String) -> Bool {
        var changed = false
        for s in new {
            if songs[s.id] == nil { order.append(s.id) }
            if songs[s.id] != s { songs[s.id] = s; changed = true }
            if scopes[s.id, default: []].insert(scope).inserted { changed = true }
        }
        return changed
    }
    mutating func remove(_ ids: [String]) {
        let gone = Set(ids)
        for id in gone { songs[id] = nil; scopes[id] = nil }
        order.removeAll { gone.contains($0) }
    }
    func visible(scope: String?, have: Set<String>) -> [WSong] {
        guard let scope else { return [] }
        return order.compactMap { have.contains($0) && scopes[$0]?.contains(scope) == true ? songs[$0] : nil }
    }
    /// Archivos de los que no se sabe ni el nombre (descargados con una versión anterior).
    func unknown(_ have: Set<String>) -> [String] { have.filter { songs[$0] == nil }.sorted() }
}

// MARK: Respuestas del servidor

enum WatchCatalogError: LocalizedError, Equatable {
    case offline, signedOut, changed, invalid
    var errorDescription: String? {
        switch self {
        case .offline: return "Sin conexión con TicoVibes. Lo descargado sí suena."
        case .signedOut: return "Abra TicoVibes en el iPhone para volver a entrar."
        case .changed: return "La música cambió. Toque para volver a cargar."
        case .invalid: return "No se pudo leer la respuesta de TicoVibes."
        }
    }
}

/// Una canción como la manda el servidor.
struct WatchTrack: Decodable, Identifiable {
    let id: String
    let kind: String
    let title: String
    var artist: String?
    var albumArtist: String?
    var duration: Double?
    var ext: String?
    var audioCodec: String?
    var atmos: Bool?

    var song: WSong? {
        guard kind == "audio" else { return nil }
        let e = (ext ?? "").lowercased(), codec = (audioCodec ?? "").lowercased()
        var direct: String?
        // MP3 y AAC el reloj los suena tal cual; lo demás, con la copia estéreo del servidor.
        if e == "mp3", codec.isEmpty || codec == "mp3" { direct = "mp3" }
        else if ["m4a", "aac", "mp4"].contains(e), codec == "aac", atmos != true { direct = "m4a" }
        return WSong(id: id, t: title, a: artist ?? albumArtist ?? "", d: duration, q: nil, o: direct)
    }
}

struct WatchAlbum: Decodable, Identifiable, Hashable {
    let id: String
    let kind: String
    let title: String
    var artist: String?
    var trackCount: Int?
}

struct WatchPage<Row: Decodable & Identifiable>: Decodable {
    struct Meta: Decodable { let snapshot: String; let offset: Int; let total: Int; let nextOffset: Int? }
    let rows: [Row]
    let page: Meta

    /// Solo una página que calza con lo pedido: ni repetidas, ni de otra instantánea, ni más larga de la cuenta.
    static func read(_ data: Data, offset: Int, limit: Int, snapshot: String?) throws -> WatchPage {
        guard let p = try? JSONDecoder().decode(WatchPage.self, from: data),
              p.page.offset == offset, snapshot == nil || snapshot == p.page.snapshot,
              p.rows.count <= limit, Set(p.rows.map(\.id)).count == p.rows.count,
              p.page.total >= offset + p.rows.count,
              p.page.nextOffset == (offset + p.rows.count < p.page.total ? offset + p.rows.count : nil),
              p.page.nextOffset == nil || !p.rows.isEmpty
        else { throw WatchCatalogError.invalid }
        return p
    }
}

enum WatchDetails {
    /// Las canciones pedidas por id, en el orden pedido. Las que el servidor ya no tiene se saltan.
    static func read(_ data: Data, requested: [String]) throws -> [WSong] {
        struct Body: Decodable { let rows: [WatchTrack] }
        guard let rows = try? JSONDecoder().decode(Body.self, from: data).rows, rows.count <= requested.count else { throw WatchCatalogError.invalid }
        let found = Dictionary(rows.compactMap { r in r.song.map { (r.id, $0) } }, uniquingKeysWith: { a, _ in a })
        guard Set(rows.map(\.id)).isSubset(of: Set(requested)) else { throw WatchCatalogError.invalid }
        return requested.compactMap { found[$0] }
    }
    static func batches(_ ids: [String], size: Int = 60) -> [[String]] {
        stride(from: 0, to: ids.count, by: size).map { Array(ids[$0..<min($0 + size, ids.count)]) }
    }
}
