import Intents

/// Siri en el HomePod (y en el iPhone): «Oye Siri, pon … en TicoVibes». Busca en lo que la app dejó en el
/// App Group y le pasa a la app qué poner; la app suena en el iPhone y el HomePod la toca por AirPlay.
final class IntentHandler: INExtension, INPlayMediaIntentHandling {
    override func handler(for intent: INIntent) -> Any { self }

    private func kind(_ t: INMediaItemType) -> String? {
        switch t {
        case .song: return "song"
        case .album: return "album"
        case .artist: return "artist"
        case .playlist: return "playlist"
        default: return nil
        }
    }

    private func item(_ e: SiriCatalog.Entry) -> INMediaItem {
        let type: INMediaItemType = ["song": .song, "album": .album, "artist": .artist, "playlist": .playlist][e.kind] ?? .music
        return INMediaItem(identifier: e.kind + ":" + e.id, title: e.name, type: type, artwork: nil, artist: e.artist.isEmpty ? nil : e.artist)
    }

    func resolveMediaItems(for intent: INPlayMediaIntent) async -> [INPlayMediaMediaItemResolutionResult] {
        guard let catalog = SiriCatalog.load() else {
            return [INPlayMediaMediaItemResolutionResult.unsupported(forReason: .loginRequired)]
        }
        let s = intent.mediaSearch
        let term = s?.mediaName ?? s?.artistName ?? s?.albumName ?? ""
        if term.isEmpty {
            // «Pon música en TicoVibes»: Aleatorio de su biblioteca.
            return [.success(with: INMediaItem(identifier: "shuffle:all", title: "Mi biblioteca", type: .music, artwork: nil))]
        }
        if catalog.remote == true {
            let request = SiriCatalog.Lookup(term: String(term.prefix(160)), kind: s.flatMap { kind($0.mediaType) },
                artist: s?.mediaName != nil ? (s?.artistName).map { String($0.prefix(160)) } : nil)
            // La extensión no conoce las credenciales ni materializa el catálogo. La app confirma la coincidencia.
            if let id = request.identifier {
                return [.success(with: INMediaItem(identifier: id, title: request.term, type: s?.mediaType ?? .music, artwork: nil))]
            }
            return [.unsupported(forReason: .unsupportedMediaType)]
        }
        var hits = catalog.search(term, kind: s.map { kind($0.mediaType) } ?? nil, artist: s?.mediaName != nil ? s?.artistName : nil)
        if hits.isEmpty, s?.mediaType != .unknown { hits = catalog.search(term) }
        guard let first = hits.first else {
            return [INPlayMediaMediaItemResolutionResult.unsupported(forReason: .unsupportedMediaType)]
        }
        return [.success(with: item(first))]
    }

    func handle(intent: INPlayMediaIntent) async -> INPlayMediaIntentResponse {
        // La app pone la música (en segundo plano, sin abrirse en pantalla).
        INPlayMediaIntentResponse(code: .handleInApp, userActivity: nil)
    }
}
