import Foundation

/// Lo que la app comparte con el widget y el control del Centro de control, a través del App Group.
/// Si el App Group no está disponible (por ejemplo, con algunas cuentas gratis), todo sigue
/// funcionando y el widget solo muestra "Abre TicoVibes".
struct NowPlayingSnapshot: Codable, Equatable {
    var title: String
    var artist: String
    var album: String
    var isPlaying: Bool
    var hasArtwork: Bool
    var themeId: String
    var updatedAt: Date

    static let empty = NowPlayingSnapshot(title: "", artist: "", album: "", isPlaying: false,
                                          hasArtwork: false, themeId: "volcan", updatedAt: .distantPast)
    var isEmpty: Bool { title.isEmpty }
}

enum SharedState {
    /// "group.<prefijo>.app", tomado del Info.plist (se arma con BUNDLE_PREFIX en Xcode).
    static var groupId: String {
        (Bundle.main.object(forInfoDictionaryKey: "TicoAppGroup") as? String) ?? "group.cr.ticovibes.app"
    }

    static var defaults: UserDefaults? { UserDefaults(suiteName: groupId) }

    static var container: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupId)
    }

    static var artworkURL: URL? { container?.appendingPathComponent("artwork.jpg") }

    private static let key = "nowPlaying"

    static func load() -> NowPlayingSnapshot {
        guard let data = defaults?.data(forKey: key),
              let snap = try? JSONDecoder().decode(NowPlayingSnapshot.self, from: data) else { return .empty }
        return snap
    }

    static func save(_ snap: NowPlayingSnapshot) {
        guard let data = try? JSONEncoder().encode(snap) else { return }
        defaults?.set(data, forKey: key)
    }

    static func saveArtwork(_ data: Data?) {
        guard let url = artworkURL else { return }
        if let data { try? data.write(to: url, options: .atomic) } else { try? FileManager.default.removeItem(at: url) }
    }
}
