import AppIntents
import Foundation

// Siri y la app Atajos. "Oye Siri, pon música en TicoVibes", "pon el álbum … en TicoVibes",
// "pausa TicoVibes", "continuar viendo en TicoVibes"…
// Las de música son AudioPlaybackIntent: suenan sin abrir la app.

// MARK: Entidades (lo que Siri puede nombrar)

// Las sugerencias y búsquedas no necesitan instanciar Library ni recorrer cada pista.
private struct SiriLookupRow: Decodable, Identifiable {
    let id: String
    let kind: String?
    let category: String?
    let title: String?
    let name: String?
    let artist: String?
    var label: String { title ?? name ?? "" }
}
private struct SiriLookupBatch<Row: Decodable>: Decodable { let rows: [Row] }
private struct SiriResumeRow: Decodable {
    let item: MediaItem
    let at: Double
    private enum CodingKeys:String,CodingKey {case continueUpdatedAt}
    init(from decoder:Decoder) throws {
        item=try MediaItem(from:decoder)
        let c=try decoder.container(keyedBy:CodingKeys.self)
        at=(try? c.decode(Double.self,forKey:.continueUpdatedAt)) ?? 0
    }
}
private struct SiriResumeRows: Decodable {let movies:[SiriResumeRow];let shows:[SiriResumeRow]}

@MainActor private enum SiriQueries {
    static func check(_ api: Api) throws {
        guard !api.token.isEmpty, AppModel.shared.api.token == api.token,
              AppModel.shared.api.baseURL == api.baseURL, !Task.isCancelled else { throw TicoIntentError.notSignedIn }
    }
    static func page(_ view: String, q: String? = nil, recent: Bool = false) async throws -> [SiriLookupRow] {
        let api = AppModel.shared.api
        try check(api)
        let page: CatalogPage<SiriLookupRow> = try await api.catalogPage(view, limit: 20, q: q, sort: recent ? "recent" : nil)
        try check(api)
        return page.rows
    }
    static func batch<Row: Decodable & Identifiable>(_ ids: [String]) async throws -> [Row] where Row.ID == String {
        let api = AppModel.shared.api
        try check(api)
        let wanted = Array(Set(ids.filter { $0.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil })).prefix(40)
        guard !wanted.isEmpty else { return [] }
        var c = URLComponents()
        c.queryItems = [URLQueryItem(name:"view",value:"details"), URLQueryItem(name:"ids",value:wanted.joined(separator:","))]
        let data = try await api.raw("/api/library?" + (c.percentEncodedQuery ?? ""))
        try check(api)
        if let o = try? JSONSerialization.jsonObject(with: data) as? [String:Any], o["items"] is [Any] { throw CatalogPageError.legacy }
        let rows = try JSONDecoder().decode(SiriLookupBatch<Row>.self,from:data).rows
        guard rows.count <= wanted.count, Set(rows.map(\.id)).count == rows.count else { throw CatalogPageError.invalid }
        return rows
    }
    static func resume() async throws -> [MediaItem] {
        let api=AppModel.shared.api
        try check(api)
        let data=try await api.raw("/api/library?view=continue")
        try check(api)
        if let obj=try? JSONSerialization.jsonObject(with:data) as? [String:Any], obj["items"] is [Any] { throw CatalogPageError.legacy }
        let rows=try JSONDecoder().decode(SiriResumeRows.self,from:data)
        guard rows.movies.count<=20, rows.shows.count<=20 else { throw CatalogPageError.invalid }
        return (rows.movies+rows.shows).sorted{$0.at>$1.at}.map(\.item)
    }
    static func tracks(_ id: String, episodes: Bool = false) async throws -> [MediaItem] {
        let api = AppModel.shared.api
        try check(api)
        var rows: [MediaItem] = [], seen = Set<String>(), snapshot: String?, total: Int?, offset = 0
        repeat {
            let page: CatalogPage<MediaItem> = try await api.catalogPage(episodes ? "episodes" : "tracks",offset:offset,snapshot:snapshot,id:id,limit:120)
            try check(api)
            guard total == nil || total == page.page.total,
                  page.rows.allSatisfy({ seen.insert($0.id).inserted && (episodes ? $0.showId == id : $0.isAudio) }) else { throw CatalogPageError.invalid }
            rows += page.rows; snapshot = page.page.snapshot; total = page.page.total
            guard let next = page.page.nextOffset else { return rows }
            offset = next
        } while true
    }
}

struct AlbumEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Álbum"
    static var defaultQuery = AlbumQuery()
    let id: String
    let title: String
    let artist: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)", subtitle: "\(artist)") }

    init(_ a: Album) { id = a.id; title = a.title; artist = a.artist }
    fileprivate init(_ row: SiriLookupRow) { id=row.id;title=row.label;artist=row.artist ?? "" }
}

struct AlbumQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [AlbumEntity] {
        try await lookup(identifiers)
    }
    @MainActor private func lookup(_ ids: [String]) async throws -> [AlbumEntity] {
        let keys=Array(ids.prefix(40))
        do {
            let rows: [SiriLookupRow] = try await SiriQueries.batch(keys.filter { $0.hasPrefix("album_") })
            return rows.filter{$0.kind=="album" && keys.contains($0.id)}.map(AlbumEntity.init)
                + keys.filter{!$0.hasPrefix("album_")}.compactMap{AppModel.shared.library.album($0)}.map(AlbumEntity.init)
        } catch CatalogPageError.legacy { return keys.compactMap{AppModel.shared.library.album($0)}.map(AlbumEntity.init) }
    }
    func entities(matching string: String) async throws -> [AlbumEntity] { try await search(string) }
    func suggestedEntities() async throws -> [AlbumEntity] { try await search(nil) }
    @MainActor private func search(_ term: String?) async throws -> [AlbumEntity] {
        do { return try await SiriQueries.page("albums",q:term,recent:term==nil).filter{$0.kind=="album"}.map(AlbumEntity.init) }
        catch CatalogPageError.legacy {
            return AppModel.shared.library.albums.lazy.filter{ term==nil || matches($0.title,term!) || matches($0.artist,term!) }.prefix(20).map(AlbumEntity.init)
        }
    }
}

struct ArtistEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Artista"
    static var defaultQuery = ArtistQuery()
    let id: String
    let name: String
    init(_ legacy: String) { id=legacy;name=legacy }
    fileprivate init(_ row: SiriLookupRow) { id=row.id;name=row.label }
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}
struct ArtistQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [ArtistEntity] {
        try await lookup(identifiers)
    }
    @MainActor private func lookup(_ ids: [String]) async throws -> [ArtistEntity] {
        let keys=Array(ids.prefix(40))
        do {
            let rows: [SiriLookupRow] = try await SiriQueries.batch(keys.filter{$0.hasPrefix("artist_")})
            return rows.filter{$0.kind=="artist" && keys.contains($0.id)}.map(ArtistEntity.init)
                + keys.filter{!$0.hasPrefix("artist_")}.map(ArtistEntity.init)
        } catch CatalogPageError.legacy { return keys.map(ArtistEntity.init) }
    }
    func entities(matching string: String) async throws -> [ArtistEntity] { try await search(string) }
    func suggestedEntities() async throws -> [ArtistEntity] { try await search(nil) }
    @MainActor private func search(_ term: String?) async throws -> [ArtistEntity] {
        do { return try await SiriQueries.page("artists",q:term).filter{$0.kind=="artist"}.map(ArtistEntity.init) }
        catch CatalogPageError.legacy {
            return AppModel.shared.library.artists.lazy.filter{term==nil || matches($0,term!)}.prefix(20).map(ArtistEntity.init)
        }
    }
}

/// Una película o una serie.
struct VideoEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Película o serie"
    static var defaultQuery = VideoQuery()
    let id: String
    let title: String
    let isShow: Bool
    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: isShow ? "Serie" : "Película")
    }
}

struct VideoQuery: EntityStringQuery {
    @MainActor private func local(_ term: String? = nil, ids: [String]? = nil) -> [VideoEntity] {
        let lib=AppModel.shared.library
        let movies=lib.movies.lazy.filter{(ids==nil || ids!.contains($0.id)) && (term==nil || matches($0.title,term!))}.prefix(20)
        let shows=lib.shows.lazy.filter{(ids==nil || ids!.contains($0.id)) && (term==nil || matches($0.name,term!))}.prefix(20)
        return movies.map{VideoEntity(id:$0.id,title:$0.title,isShow:false)}
            + shows.map{VideoEntity(id:$0.id,title:$0.name,isShow:true)}
    }
    func entities(for identifiers: [String]) async throws -> [VideoEntity] { try await lookup(identifiers) }
    @MainActor private func lookup(_ ids: [String]) async throws -> [VideoEntity] {
        do {
            let rows: [SiriLookupRow] = try await SiriQueries.batch(ids)
            return rows.filter{ids.contains($0.id) && ($0.category=="movie" || $0.name != nil && $0.category==nil)}
                .map{VideoEntity(id:$0.id,title:$0.label,isShow:$0.category != "movie")}
        } catch CatalogPageError.legacy { return local(ids:ids) }
    }
    func entities(matching string: String) async throws -> [VideoEntity] { try await search(string) }
    func suggestedEntities() async throws -> [VideoEntity] { try await search(nil) }
    @MainActor private func search(_ term: String?) async throws -> [VideoEntity] {
        do {
            let movies = try await SiriQueries.page("movies",q:term,recent:term==nil)
            let shows = try await SiriQueries.page("shows",q:term,recent:term==nil)
            return movies.map{VideoEntity(id:$0.id,title:$0.label,isShow:false)}
                + shows.map{VideoEntity(id:$0.id,title:$0.label,isShow:true)}
        } catch CatalogPageError.legacy { return local(term) }
    }
}

/// Coincidencia sin tildes ni mayúsculas ("cancion" encuentra "Canción").
func matches(_ text: String, _ query: String) -> Bool {
    text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil
}

@MainActor private func requireLogin() throws {
    if AppModel.shared.token.isEmpty { throw TicoIntentError.notSignedIn }
}

enum TicoIntentError: Error, CustomLocalizedStringResourceConvertible {
    case notSignedIn, emptyLibrary, nothingToResume
    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .notSignedIn: return "Abre TicoVibes y entra con tu usuario primero."
        case .emptyLibrary: return "Abre TicoVibes una vez para que cargue tu biblioteca."
        case .nothingToResume: return "No tienes nada a medias."
        }
    }
}

// MARK: Música

struct PlayMusicIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Poner música"
    static var description = IntentDescription("Pone toda tu música en orden aleatorio.")

    func perform() async throws -> some IntentResult {
        try await startMusic()
        return .result()
    }
    @MainActor private func startMusic() async throws {
        try requireLogin()
        let app=AppModel.shared
        var tracks=app.myLibrary.music.isEmpty ? app.library.music : app.myLibrary.music
        if tracks.isEmpty {
            let api=app.api
            var page: CatalogPage<MediaItem> = try await api.catalogPage("music",limit:120,mine:true)
            try SiriQueries.check(api)
            if page.rows.isEmpty { page=try await api.catalogPage("music",limit:120);try SiriQueries.check(api) }
            tracks=page.rows
        }
        guard !tracks.isEmpty else {throw TicoIntentError.emptyLibrary}
        AudioPlayer.shared.play(tracks,shuffle:true,endless:true)
    }
}

/// Un atajo guardado con una versión anterior trae la clave local y no el id del servidor: se busca por nombre.
@MainActor
private func groupTracks(_ id:String, prefix:String, find:(Api) async throws -> MusicCatalogRow?, local:(Library) -> [MediaItem]) async throws -> [MediaItem] {
    if id.hasPrefix(prefix) { return try await SiriQueries.tracks(id) }
    let app=AppModel.shared
    let known=local(app.library)
    guard known.isEmpty, app.library.isPartial else { return known }
    guard let row=try await find(app.api) else { return [] }
    return try await SiriQueries.tracks(row.id)
}

struct PlayAlbumIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Poner un álbum"
    @Parameter(title: "Álbum") var album: AlbumEntity
    @Parameter(title: "Aleatorio", default: false) var shuffle: Bool

    static var parameterSummary: some ParameterSummary { Summary("Poner \(\.$album)") { \.$shuffle } }

    func perform() async throws -> some IntentResult {
        let id = album.id, shuffle = shuffle
        try await play(id, shuffle:shuffle)

        return .result()
    }
    @MainActor private func play(_ id:String, shuffle:Bool) async throws {
        try requireLogin()
        let tracks = try await groupTracks(id, prefix:"album_") { try await $0.catalogAlbum(key:id) } local: { $0.album(id)?.tracks ?? [] }
        guard !tracks.isEmpty else { throw TicoIntentError.emptyLibrary }
        AudioPlayer.shared.play(tracks,shuffle:shuffle)
    }
}

struct PlayArtistIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Poner un artista"
    @Parameter(title: "Artista") var artist: ArtistEntity

    static var parameterSummary: some ParameterSummary { Summary("Poner música de \(\.$artist)") }

    func perform() async throws -> some IntentResult {
        let name = artist.id
        try await play(name)
        return .result()
    }
    @MainActor private func play(_ id:String) async throws {
        try requireLogin()
        let tracks=try await groupTracks(id,prefix:"artist_") { try await $0.catalogArtist(named:id) } local: { $0.albums(by:id).flatMap(\.tracks) }
        guard !tracks.isEmpty else { throw TicoIntentError.emptyLibrary }
        AudioPlayer.shared.play(tracks,shuffle:true)
    }
}

struct PauseMusicIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Pausar la música"
    func perform() async throws -> some IntentResult {
        await MainActor.run { AudioPlayer.shared.pause() }
        return .result()
    }
}

struct ResumeMusicIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Seguir con la música"
    func perform() async throws -> some IntentResult {
        await MainActor.run { AudioPlayer.shared.resume() }
        return .result()
    }
}

// MARK: Video (abre la app)

struct WatchIntent: AppIntent {
    static var title: LocalizedStringResource = "Ver una película o serie"
    static var openAppWhenRun = true
    @Parameter(title: "Película o serie") var video: VideoEntity

    static var parameterSummary: some ParameterSummary { Summary("Ver \(\.$video)") }

    func perform() async throws -> some IntentResult {
        let v = video
        try await watch(v)
        return .result()
    }
    @MainActor private func watch(_ v:VideoEntity) async throws {
        try requireLogin()
        let app=AppModel.shared
        do {
            if v.isShow {
                let episodes=try await SiriQueries.tracks(v.id,episodes:true)
                let resumed=try await SiriQueries.resume().first{$0.showId==v.id}
                app.watching=resumed ?? episodes.first
            } else {
                let rows:[MediaItem]=try await SiriQueries.batch([v.id])
                app.watching=rows.first{$0.id==v.id && $0.category=="movie"}
            }
        } catch CatalogPageError.legacy {
            if v.isShow, let show=app.library.show(v.id) { app.watching=app.nextEpisode(of:show) }
            else { app.watching=app.library.item(v.id) }
        }
        guard app.watching != nil else { throw TicoIntentError.emptyLibrary }
    }
}

struct ContinueWatchingIntent: AppIntent {
    static var title: LocalizedStringResource = "Continuar viendo"
    static var description = IntentDescription("Sigue la última película o episodio que dejaste a medias.")
    static var openAppWhenRun = true

    func perform() async throws -> some IntentResult {
        try await resume()
        return .result()
    }
    @MainActor private func resume() async throws {
        try requireLogin()
        let app=AppModel.shared
        let rows:[MediaItem]
        do { rows=try await SiriQueries.resume() }
        catch CatalogPageError.legacy { rows=app.continueWatching }
        guard let first=rows.first else {throw TicoIntentError.nothingToResume}
        app.watching=first
    }
}

// MARK: Frases de Siri

struct TicoShortcuts: AppShortcutsProvider {
    static var shortcutTileColor: ShortcutTileColor = .red

    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: PlayMusicIntent(), phrases: [
            "Pon música en \(.applicationName)",
            "Poner música en \(.applicationName)",
            "Reproduce música en \(.applicationName)",
            "Música aleatoria en \(.applicationName)",
        ], shortTitle: "Poner música", systemImageName: "shuffle")
        AppShortcut(intent: PlayAlbumIntent(), phrases: [
            "Pon el álbum \(\.$album) en \(.applicationName)",
            "Pon \(\.$album) en \(.applicationName)",
            "Reproduce \(\.$album) en \(.applicationName)",
        ], shortTitle: "Poner un álbum", systemImageName: "square.stack")
        AppShortcut(intent: PlayArtistIntent(), phrases: [
            "Pon música de \(\.$artist) en \(.applicationName)",
            "Pon a \(\.$artist) en \(.applicationName)",
        ], shortTitle: "Poner un artista", systemImageName: "music.mic")
        AppShortcut(intent: PauseMusicIntent(), phrases: [
            "Pausa \(.applicationName)",
            "Pausa la música en \(.applicationName)",
        ], shortTitle: "Pausar", systemImageName: "pause.fill")
        AppShortcut(intent: ResumeMusicIntent(), phrases: [
            "Sigue con \(.applicationName)",
            "Sigue la música en \(.applicationName)",
        ], shortTitle: "Seguir", systemImageName: "play.fill")
        AppShortcut(intent: NextTrackIntent(), phrases: [
            "Siguiente canción en \(.applicationName)",
            "Otra canción en \(.applicationName)",
        ], shortTitle: "Siguiente", systemImageName: "forward.fill")
        AppShortcut(intent: PreviousTrackIntent(), phrases: [
            "Canción anterior en \(.applicationName)",
        ], shortTitle: "Anterior", systemImageName: "backward.fill")
        AppShortcut(intent: WatchIntent(), phrases: [
            "Ver \(\.$video) en \(.applicationName)",
            "Pon \(\.$video) en \(.applicationName)",
        ], shortTitle: "Ver", systemImageName: "film")
        AppShortcut(intent: ContinueWatchingIntent(), phrases: [
            "Continuar viendo en \(.applicationName)",
            "Sigue viendo en \(.applicationName)",
        ], shortTitle: "Continuar viendo", systemImageName: "play.rectangle")
    }
}
