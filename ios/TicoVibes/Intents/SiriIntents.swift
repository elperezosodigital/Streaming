import AppIntents
import Foundation

// Siri y la app Atajos. "Oye Siri, pon música en TicoVibes", "pon el álbum … en TicoVibes",
// "pausa TicoVibes", "continuar viendo en TicoVibes"…
// Las de música son AudioPlaybackIntent: suenan sin abrir la app.

// MARK: Entidades (lo que Siri puede nombrar)

struct AlbumEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Álbum"
    static var defaultQuery = AlbumQuery()
    let id: String
    let title: String
    let artist: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)", subtitle: "\(artist)") }

    init(_ a: Album) { id = a.id; title = a.title; artist = a.artist }
}

struct AlbumQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [AlbumEntity] {
        await MainActor.run { identifiers.compactMap { AppModel.shared.library.album($0) }.map(AlbumEntity.init) }
    }
    func entities(matching string: String) async throws -> [AlbumEntity] {
        await MainActor.run {
            AppModel.shared.library.albums.filter { matches($0.title, string) || matches($0.artist, string) }.map(AlbumEntity.init)
        }
    }
    func suggestedEntities() async throws -> [AlbumEntity] {
        await MainActor.run { AppModel.shared.library.albums.map(AlbumEntity.init) }
    }
}

struct ArtistEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Artista"
    static var defaultQuery = ArtistQuery()
    let id: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(id)") }
}

struct ArtistQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [ArtistEntity] { identifiers.map(ArtistEntity.init) }
    func entities(matching string: String) async throws -> [ArtistEntity] {
        await MainActor.run { AppModel.shared.library.artists.filter { matches($0, string) }.map(ArtistEntity.init) }
    }
    func suggestedEntities() async throws -> [ArtistEntity] {
        await MainActor.run { AppModel.shared.library.artists.map(ArtistEntity.init) }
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
    @MainActor private func all() -> [VideoEntity] {
        let lib = AppModel.shared.library
        return lib.movies.map { VideoEntity(id: $0.id, title: $0.title, isShow: false) }
            + lib.shows.map { VideoEntity(id: $0.id, title: $0.name, isShow: true) }
    }
    func entities(for identifiers: [String]) async throws -> [VideoEntity] {
        await MainActor.run { all().filter { identifiers.contains($0.id) } }
    }
    func entities(matching string: String) async throws -> [VideoEntity] {
        await MainActor.run { all().filter { matches($0.title, string) } }
    }
    func suggestedEntities() async throws -> [VideoEntity] { await MainActor.run { all() } }
}

/// Coincidencia sin tildes ni mayúsculas ("cancion" encuentra "Canción").
func matches(_ text: String, _ query: String) -> Bool {
    text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil
}

@MainActor private func requireLogin() throws {
    if AppModel.shared.token.isEmpty { throw TicoIntentError.notSignedIn }
    if AppModel.shared.library.items.isEmpty { throw TicoIntentError.emptyLibrary }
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
        try await MainActor.run {
            try requireLogin()
            let app = AppModel.shared
            AudioPlayer.shared.play(app.myLibrary.music.isEmpty ? app.library.music : app.myLibrary.music, shuffle: true, endless: true)
        }
        return .result()
    }
}

struct PlayAlbumIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Poner un álbum"
    @Parameter(title: "Álbum") var album: AlbumEntity
    @Parameter(title: "Aleatorio", default: false) var shuffle: Bool

    static var parameterSummary: some ParameterSummary { Summary("Poner \(\.$album)") { \.$shuffle } }

    func perform() async throws -> some IntentResult {
        let id = album.id, shuffle = shuffle
        try await MainActor.run {
            try requireLogin()
            if let a = AppModel.shared.library.album(id) { AudioPlayer.shared.play(a.tracks, shuffle: shuffle) }
        }
        return .result()
    }
}

struct PlayArtistIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Poner un artista"
    @Parameter(title: "Artista") var artist: ArtistEntity

    static var parameterSummary: some ParameterSummary { Summary("Poner música de \(\.$artist)") }

    func perform() async throws -> some IntentResult {
        let name = artist.id
        try await MainActor.run {
            try requireLogin()
            let tracks = AppModel.shared.library.albums(by: name).flatMap(\.tracks)
            AudioPlayer.shared.play(tracks, shuffle: true)
        }
        return .result()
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
        try await MainActor.run {
            try requireLogin()
            let app = AppModel.shared
            if v.isShow, let show = app.library.show(v.id) { app.watching = app.nextEpisode(of: show) }
            else { app.watching = app.library.item(v.id) }
        }
        return .result()
    }
}

struct ContinueWatchingIntent: AppIntent {
    static var title: LocalizedStringResource = "Continuar viendo"
    static var description = IntentDescription("Sigue la última película o episodio que dejaste a medias.")
    static var openAppWhenRun = true

    func perform() async throws -> some IntentResult {
        try await MainActor.run {
            try requireLogin()
            guard let item = AppModel.shared.continueWatching.first else { throw TicoIntentError.nothingToResume }
            AppModel.shared.watching = item
        }
        return .result()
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
