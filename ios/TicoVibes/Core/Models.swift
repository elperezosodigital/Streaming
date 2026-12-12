import Foundation

/// Un archivo de la biblioteca, tal como lo devuelve GET /api/library.
struct MediaItem: Codable, Identifiable, Hashable {
    let id: String
    let kind: String            // "video" | "audio"
    let category: String?       // movie | show | music
    let title: String
    let folder: String?
    let ext: String?
    let needsTranscode: Bool?
    let mtime: Double?
    let year: Int?
    let plot: String?
    let duration: Double?
    let showId: String?
    let showName: String?
    let season: Int?
    let episode: Int?
    let artist: String?
    let albumArtist: String?
    let album: String?
    let track: Int?
    let disc: Int?
    let subtitles: [SubtitleInfo]?
    let genres: [String]?
    let rating: Double?
    let backdrop: String?
    let width: Int?
    let height: Int?
    let hdr: Bool?
    /// Códec de audio según ffprobe (aac, alac, eac3, truehd…), canales y si es Dolby Atmos.
    let audioCodec: String?
    let channels: Int?
    let atmos: Bool?
    let size: Double?

    enum CodingKeys: String, CodingKey {
        case id, kind, category, title, folder, ext, needsTranscode, mtime, year, plot, duration, showId, showName,
             season, episode, artist, albumArtist, album, track, disc, subtitles, genres, rating, backdrop, width, height, hdr,
             audioCodec, channels, atmos, size
    }

    // Lectura tolerante: si un dato viene raro (un año como texto, por ejemplo) se ignora ese dato,
    // no toda la biblioteca.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = c.lenient(.kind) ?? "video"
        category = c.lenient(.category)
        title = c.lenient(.title) ?? "Sin título"
        folder = c.lenient(.folder)
        ext = c.lenient(.ext)
        needsTranscode = c.lenient(.needsTranscode)
        mtime = c.number(.mtime)
        year = c.int(.year)
        plot = c.lenient(.plot)
        duration = c.number(.duration)
        showId = c.lenient(.showId)
        showName = c.lenient(.showName)
        season = c.int(.season)
        episode = c.int(.episode)
        artist = c.lenient(.artist)
        albumArtist = c.lenient(.albumArtist)
        album = c.lenient(.album)
        track = c.int(.track)
        disc = c.int(.disc)
        subtitles = c.lenient(.subtitles)
        genres = c.lenient(.genres)
        rating = c.number(.rating)
        backdrop = c.lenient(.backdrop)
        width = c.int(.width)
        height = c.int(.height)
        hdr = c.lenient(.hdr)
        audioCodec = c.lenient(.audioCodec)
        channels = c.int(.channels)
        atmos = c.lenient(.atmos)
        size = c.number(.size)
    }

    var isVideo: Bool { kind == "video" }
    var isAudio: Bool { kind == "audio" }
    var isEpisode: Bool { isVideo && showId != nil }

    var artistName: String { albumArtist ?? artist ?? folder?.components(separatedBy: " / ").first ?? "Artista desconocido" }
    var songArtist: String { artist ?? albumArtist ?? artistName }
    var albumName: String { album ?? folder?.components(separatedBy: " / ").last ?? "Álbum" }
    /// Clave para agrupar canciones en álbumes.
    var albumKey: String { "\(artistName.lowercased())|\(albumName.lowercased())" }

    var seconds: Double { duration ?? 0 }

    /// Lo que AVPlayer reproduce tal cual (sin convertir en el servidor).
    var playsDirectly: Bool {
        let e = (ext ?? "").lowercased()
        if isAudio {
            // E-AC-3 (Dolby Atmos) en m4a/mp4 sí: el iPhone lo da como Audio espacial.
            // TrueHD, Opus y Vorbis no, ni los contenedores mka/mkv/ec3/ogg.
            let containerOk = ["mp3", "m4a", "mp4", "aac", "flac", "wav", "aif", "aiff", "alac", "caf"].contains(e)
            let codec = (audioCodec ?? "").lowercased()
            let codecOk = codec.isEmpty || ["aac", "alac", "mp3", "flac", "eac3", "ac3"].contains(codec) || codec.hasPrefix("pcm")
            return containerOk && codecOk
        }
        return ["mp4", "m4v", "mov"].contains(e)
    }

    var isAtmos: Bool { atmos == true }

    var episodeLabel: String {
        guard let s = season, let e = episode else { return title }
        return "T\(s) · E\(e)"
    }

    var resolutionLabel: String? {
        guard let w = width else { return nil }
        let base = w >= 3000 ? "4K" : w >= 1800 ? "1080p" : w >= 1200 ? "720p" : "SD"
        return (hdr ?? false) ? base + " HDR" : base
    }
}

struct SubtitleInfo: Codable, Hashable {
    let lang: String?
    let label: String?
}

struct ShowInfo: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let year: Int?
    let plot: String?
    let genres: [String]?
    let rating: Double?
    let backdrop: String?

    enum CodingKeys: String, CodingKey { case id, name, year, plot, genres, rating, backdrop }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(.name) ?? "Serie"
        year = c.int(.year)
        plot = c.lenient(.plot)
        genres = c.lenient(.genres)
        rating = c.number(.rating)
        backdrop = c.lenient(.backdrop)
    }
}

extension KeyedDecodingContainer {
    func lenient<T: Decodable>(_ key: Key) -> T? { (try? decodeIfPresent(T.self, forKey: key)) ?? nil }

    func number(_ key: Key) -> Double? {
        if let d: Double = lenient(key) { return d }
        if let s: String = lenient(key) { return Double(s) }
        return nil
    }

    func int(_ key: Key) -> Int? {
        if let i: Int = lenient(key) { return i }
        if let d: Double = lenient(key) { return Int(d) }
        if let s: String = lenient(key) { return Int(s.prefix(4)) ?? Int(s) }
        return nil
    }
}

struct LibraryResponse: Codable {
    let scannedAt: String?
    let items: [MediaItem]
    let shows: [ShowInfo]?
    let ffmpeg: Bool?
    let requestsPending: Int?
    /// Versiones livianas (1080p MP4) preparadas en la PC: id -> estado.
    let optimized: [String: OptimizedJob]?
}

struct OptimizedJob: Codable { let status: String? }

/// Emisora de radio en vivo (la agrega el administrador en la web). La señal pasa por el servidor.
struct Station: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let tags: [String]?
    let logo: String?       // /api/radio/<id>/logo
    let stream: String?     // /radio/<id>

    var tagline: String {
        let t = (tags ?? []).prefix(3).joined(separator: " · ")
        return t.isEmpty ? "Radio en vivo" : t
    }
}

extension MediaItem {
    /// Una emisora como elemento de la cola del reproductor de música (kind "radio").
    init(station s: Station) {
        id = "radio:" + s.id; kind = "radio"; category = nil; title = s.name; folder = nil; ext = nil
        needsTranscode = nil; mtime = nil; year = nil; plot = nil; duration = nil; showId = nil; showName = nil
        season = nil; episode = nil; artist = s.tagline; albumArtist = nil; album = "Radio en vivo"; track = nil; disc = nil
        subtitles = nil; genres = s.tags; rating = nil; backdrop = s.logo; width = nil; height = nil; hdr = nil
        audioCodec = nil; channels = nil; atmos = nil; size = nil
    }
    var isRadio: Bool { kind == "radio" }
    var stationId: String { id.hasPrefix("radio:") ? String(id.dropFirst(6)) : id }
}

/// Pedido de música ("¿me agregas este álbum?").
struct MusicRequest: Codable, Identifiable, Hashable {
    let id: String
    let userId: String?
    let userName: String?
    let kind: String          // album | cancion | artista | pelicula | serie
    let artist: String
    let title: String?
    let note: String?
    let status: String        // pendiente | agregado | rechazado
    let adminNote: String?
    let createdAt: Double?
    var year: String? = nil
    var image: String? = nil  // carátula o póster (viene de Identificar)

    var isVideo: Bool { kind == "pelicula" || kind == "serie" }
    var kindLabel: String {
        switch kind {
        case "album": return "Álbum"
        case "cancion": return "Canción"
        case "pelicula": return "Película"
        case "serie": return "Serie"
        default: return "Artista"
        }
    }
    /// Lo que se pidió, como se muestra en la lista.
    var displayTitle: String {
        if isVideo { return (title ?? "") + (year.map { " (\($0))" } ?? "") }
        if let title, !title.isEmpty { return artist.isEmpty ? title : "\(title) · \(artist)" }
        return artist
    }
}

/// Respuesta de Identificar: las opciones y, para canciones de banda sonora, la película o serie.
struct IdentifySearch: Decodable {
    let results: [IdentifyResult]
    var related: [IdentifyResult]? = nil
}
struct IdentifyCapabilities: Decodable { let dialogue: Bool; let shazamAndroid: Bool }
struct DialogueResult: Decodable {
    let text: String
    let results: [IdentifyResult]
    var note: String? = nil
}

/// Resultado de Identificar: una canción, película o serie encontrada en internet.
struct IdentifyResult: Codable, Identifiable, Hashable {
    let type: String          // cancion | pelicula | serie
    let title: String
    var artist: String? = nil
    var album: String? = nil
    var year: String? = nil
    var original: String? = nil
    var overview: String? = nil
    var image: String? = nil
    var extId: String? = nil
    var have: Bool? = nil
    var id: String { extId ?? "\(type)|\(title)|\(artist ?? "")|\(year ?? "")" }
}

struct Show: Identifiable, Hashable {
    let id: String
    let name: String
    let year: Int?
    let plot: String?
    let genres: [String]
    let rating: Double?
    let episodes: [MediaItem]

    var seasons: [Int] { Array(Set(episodes.compactMap { $0.season })).sorted() }
    func episodes(in season: Int) -> [MediaItem] { episodes.filter { ($0.season ?? 0) == season } }
}

struct Album: Identifiable, Hashable {
    let id: String
    let title: String
    let artist: String
    let year: Int?
    let tracks: [MediaItem]
    var cover: MediaItem { tracks[0] }
    var totalSeconds: Double { tracks.reduce(0) { $0 + $1.seconds } }
    var isAtmos: Bool { tracks.contains { $0.isAtmos } }
}

/// La biblioteca ya agrupada para las pantallas.
struct Library {
    let items: [MediaItem]
    let ffmpeg: Bool
    let movies: [MediaItem]
    let shows: [Show]
    let music: [MediaItem]
    let albums: [Album]
    let artists: [String]
    let recentMovies: [MediaItem]
    let recentAlbums: [Album]
    let atmosAlbums: [Album]
    let requestsPending: Int
    let livianaReady: Set<String>
    private let byId: [String: MediaItem]
    private let source: LibraryResponse

    static let empty = Library(response: LibraryResponse(scannedAt: nil, items: [], shows: [], ffmpeg: false, requestsPending: nil, optimized: nil))

    init(response r: LibraryResponse) {
        source = r
        items = r.items
        ffmpeg = r.ffmpeg ?? false
        requestsPending = r.requestsPending ?? 0
        livianaReady = Set((r.optimized ?? [:]).filter { $0.value.status == "done" }.keys)
        byId = Dictionary(r.items.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let videos = r.items.filter { $0.isVideo }
        movies = videos.filter { !$0.isEpisode }.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        recentMovies = Array(videos.filter { !$0.isEpisode }.sorted { ($0.mtime ?? 0) > ($1.mtime ?? 0) }.prefix(20))

        let info = Dictionary((r.shows ?? []).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        shows = Dictionary(grouping: videos.filter { $0.isEpisode }, by: { $0.showId! })
            .map { id, eps in
                let i = info[id]
                return Show(id: id, name: i?.name ?? eps[0].showName ?? "Serie", year: i?.year, plot: i?.plot,
                            genres: i?.genres ?? [], rating: i?.rating,
                            episodes: eps.sorted { (($0.season ?? 0), ($0.episode ?? 0)) < (($1.season ?? 0), ($1.episode ?? 0)) })
            }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }

        music = r.items.filter { $0.isAudio }
        albums = Dictionary(grouping: music, by: { $0.albumKey })
            .map { key, tracks in
                let sorted = tracks.sorted { (($0.disc ?? 1), ($0.track ?? 999), $0.title) < (($1.disc ?? 1), ($1.track ?? 999), $1.title) }
                return Album(id: key, title: sorted[0].albumName, artist: sorted[0].artistName,
                             year: sorted.compactMap { $0.year }.first, tracks: sorted)
            }
            .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        artists = Array(Set(music.map { $0.artistName })).sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
        atmosAlbums = albums.filter { $0.isAtmos }
        recentAlbums = Array(albums.sorted { ($0.tracks.map { $0.mtime ?? 0 }.max() ?? 0) > ($1.tracks.map { $0.mtime ?? 0 }.max() ?? 0) }.prefix(12))
    }

    func item(_ id: String) -> MediaItem? { byId[id] }
    /// La misma biblioteca con solo algunos elementos (p. ej. la música de "Mi biblioteca").
    func filtered(_ keep: (MediaItem) -> Bool) -> Library {
        Library(response: LibraryResponse(scannedAt: source.scannedAt, items: items.filter(keep), shows: source.shows,
                                          ffmpeg: source.ffmpeg, requestsPending: source.requestsPending, optimized: source.optimized))
    }
    /// Una biblioteca armada con otros elementos (p. ej. lo descargado en el aparato).
    func with(items more: [MediaItem]) -> Library {
        Library(response: LibraryResponse(scannedAt: source.scannedAt, items: more, shows: source.shows,
                                          ffmpeg: source.ffmpeg, requestsPending: source.requestsPending, optimized: source.optimized))
    }
    func show(_ id: String) -> Show? { shows.first { $0.id == id } }
    func album(_ id: String) -> Album? { albums.first { $0.id == id } }
    func albums(by artist: String) -> [Album] { albums.filter { $0.artist == artist } }
    var songs: [MediaItem] { music.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending } }
}

/// Perfil de la pantalla "¿Quién está viendo?".
struct UserProfile: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let color: String?
    let theme: String?
    let isAdmin: Bool?
    let hasPin: Bool?
    /// Foto de perfil: ruta relativa (/api/users/<id>/avatar?v=…) o nil.
    let avatar: String?
}

struct LoginResponse: Codable {
    let token: String
    let user: UserProfile
}

struct ServerProgress: Codable {
    let t: Double?
    let duration: Double?
    let finished: Bool?
    let updatedAt: Double?
}

/// Playlist de un usuario: nombre y canciones en orden (ids). Cada persona tiene las suyas.
struct Playlist: Codable, Identifiable, Hashable {
    let id: String
    var name: String
    var songs: [String]
    var createdAt: Double?
    var updatedAt: Double?
    /// Compartida con la casa (como las colaborativas de Spotify): toda la casa la ve y le agrega canciones.
    var shared: Bool?
    /// En las compartidas por otra persona: de quién es.
    var owner: String?
    var ownerName: String?
    /// Quién agregó cada canción (id de canción -> nombre).
    var addedByName: [String: String]?
}

/// Abre una playlist desde Biblioteca (se busca por id para ver siempre lo último guardado).
struct PlaylistRef: Hashable { let id: String }

/// Canciones que se quieren agregar a una playlist (abre la hoja para elegir cuál).
struct PlaylistPick: Identifiable { let id = UUID(); let songs: [String] }
