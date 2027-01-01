import Foundation

/// Lo que Siri puede pedir en el HomePod («Oye Siri, pon Shakira en TicoVibes»): canciones, álbumes,
/// artistas y playlists. La app lo guarda en el App Group y la extensión de Siri lo busca ahí.
struct SiriCatalog: Codable {
    struct Entry: Codable, Hashable {
        /// "song", "album", "artist" o "playlist".
        let kind: String
        /// Id de la canción, del álbum o de la playlist; para un artista, su nombre.
        let id: String
        let name: String
        let artist: String
    }
    var entries: [Entry]
    // Los servidores nuevos resuelven la petición en la app autenticada. Nunca se guarda el token en el App Group.
    var remote: Bool? = nil

    struct Lookup: Codable {
        let term: String
        let kind: String?
        let artist: String?
        var identifier: String? {
            (try? JSONEncoder().encode(self)).map { "lookup:" + $0.base64EncodedString() }
        }
        static func from(_ id: String) -> Lookup? {
            guard id.hasPrefix("lookup:"), id.count <= 4096,
                  let data = Data(base64Encoded: String(id.dropFirst(7))),
                  let request = try? JSONDecoder().decode(Self.self, from: data),
                  !request.term.isEmpty, request.term.count <= 160 else { return nil }
            return request
        }
    }

    static var url: URL? {
        let group = (Bundle.main.object(forInfoDictionaryKey: "TicoAppGroup") as? String) ?? "group.cr.ticovibes.app"
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("siri-catalogo.json")
    }

    static func load() -> SiriCatalog? {
        guard let u = url, let d = try? Data(contentsOf: u) else { return nil }
        return try? JSONDecoder().decode(SiriCatalog.self, from: d)
    }

    func save() {
        guard let u = Self.url, let d = try? JSONEncoder().encode(self) else { return }
        try? d.write(to: u, options: .atomic)
    }

    private static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "es")).lowercased()
    }

    /// Busca lo que dijo la persona. kind: lo que pidió (nil = cualquiera). Lo exacto va primero.
    func search(_ term: String, kind: String? = nil, artist: String? = nil) -> [Entry] {
        let t = Self.fold(term)
        let a = artist.map(Self.fold)
        guard !t.isEmpty else { return [] }
        func score(_ e: Entry) -> Int {
            let n = Self.fold(e.name)
            var s = n == t ? 100 : n.hasPrefix(t) ? 60 : n.contains(t) ? 40 : 0
            if s == 0 { return 0 }
            if let a, Self.fold(e.artist).contains(a) { s += 30 }
            // Si no se dijo qué es, primero artistas, luego álbumes, playlists y canciones.
            s += ["artist": 4, "album": 3, "playlist": 2, "song": 1][e.kind] ?? 0
            return s
        }
        var best: [(entry: Entry, score: Int)] = []
        for entry in entries where kind == nil || entry.kind == kind {
            let value = score(entry)
            guard value > 0 else { continue }
            if best.count == 10, value <= best[9].score { continue }
            let index = best.firstIndex { $0.score < value } ?? best.count
            best.insert((entry, value), at: index)
            if best.count > 10 { best.removeLast() }
        }
        return best.map(\.entry)
    }
}
