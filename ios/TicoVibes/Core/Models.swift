import Foundation

// Los grupos se decodifican sin materializar sus canciones ni sus carátulas.
struct MusicCatalogRow: Codable, Identifiable, Hashable {
    let id: String
    let kind: String
    let title: String?
    let name: String?
    let artist: String?
    let artistId: String?
    let coverId: String
    let trackCount: Int
    let albumCount: Int?
    let year: Int?
    let atmos: Bool?
    var label: String { title ?? name ?? "" }
}

/// Ventana de una lista local ya seleccionada; los índices siguen siendo los de la cola completa.
struct CatalogListWindow {
    let range: Range<Int>
    let previous: Int?
    let next: Int?

    init(count: Int, offset: Int, limit: Int) {
        let total = max(0, count), size = max(1, limit)
        let start = min(max(0, offset), total)
        let end = start + min(size, total - start)
        range = start..<end
        previous = start > 0 ? max(0, start - size) : nil
        next = end < total ? end : nil
    }
}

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
    /// Series: dónde está la intro [inicio, fin] y en qué segundo empiezan los créditos (los marca el servidor).
    let intro: [Double]?
    let credits: Double?
    /// Idiomas del audio que trae el archivo (solo si hay más de uno).
    let audioTracks: [AudioTrackInfo]?
    /// Películas: edad recomendada, tráiler (archivo propio o YouTube), reparto y director.
    let age: Int?
    let trailerKey: String?
    let trailerExt: String?
    let cast: [String]?
    let director: String?
    /// Otras versiones del mismo título (4K, 1080p, doblada…), la principal primero; comparten un solo progreso.
    var versions: [MediaItem]? = nil
    /// Nombre de esta versión («4K», «Doblada», «Edición del director»).
    var versionLabel: String? = nil
    /// Extras para ver desde la ficha (escenas eliminadas, detrás de cámaras…) y su tipo.
    var extras: [MediaItem]? = nil
    var extraType: String? = nil
    /// Insignias del póster: 4K, HDR, Dolby Vision, Atmos, Nuevo.
    var badges: [String]? = nil
    /// Calificación de la familia (la persona y sus amigos): % de 👍 y cuántos votaron.
    var familia: Familia? = nil
    /// Saga de TMDB a la que pertenece.
    var collectionId: Int? = nil
    var collectionName: String? = nil
    /// Capítulos con nombre (se ven al adelantar).
    var chapters: [Chapter]? = nil
    /// Volumen parejo (EBU R128): cuánto bajar esta canción y todo su álbum, en dB (lo mide el servidor).
    var gainDb: Double? = nil
    var albumGainDb: Double? = nil
    /// Música: tempo, tono (rueda Camelot, p. ej. «8A») y el segundo donde baja el volumen al final
    /// (lo mide el servidor al analizar). Para el modo DJ.
    var bpm: Double? = nil
    var camelot: String? = nil
    var fadeAt: Double? = nil
    /// Resumen autorizado de álbum que acompaña una pista consultada por ID.
    var catalogAlbum: MusicCatalogRow? = nil

    enum CodingKeys: String, CodingKey {
        case id, kind, category, title, folder, ext, needsTranscode, mtime, year, plot, duration, showId, showName,
             season, episode, artist, albumArtist, album, track, disc, subtitles, genres, rating, backdrop, width, height, hdr,
             audioCodec, channels, atmos, size, intro, credits, audioTracks, age, trailerKey, trailerExt, cast, director,
             versions, versionLabel, extras, extraType, badges, familia, collectionId, collectionName, chapters,
             gainDb, albumGainDb,
             bpm, camelot, fadeAt, catalogAlbum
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
        intro = c.lenient(.intro)
        credits = c.number(.credits)
        audioTracks = c.lenient(.audioTracks)
        age = c.int(.age)
        trailerKey = c.lenient(.trailerKey)
        trailerExt = c.lenient(.trailerExt)
        cast = c.lenient(.cast)
        director = c.lenient(.director)
        gainDb = c.number(.gainDb)
        albumGainDb = c.number(.albumGainDb)
        versions = c.lenient(.versions)
        versionLabel = c.lenient(.versionLabel)
        extras = c.lenient(.extras)
        extraType = c.lenient(.extraType)
        badges = c.lenient(.badges)
        familia = c.lenient(.familia)
        collectionId = c.int(.collectionId)
        collectionName = c.lenient(.collectionName)
        chapters = c.lenient(.chapters)
        bpm = c.number(.bpm)
        camelot = c.lenient(.camelot)
        fadeAt = c.number(.fadeAt)
        catalogAlbum = c.lenient(.catalogAlbum)
    }

    /// Nombre del capítulo en ese segundo (si el archivo trae capítulos con nombre).
    func chapter(at seconds: Double) -> String? {
        chapters?.last(where: { $0.start <= seconds + 0.5 })?.title
    }

    /// La misma clave de álbum que usa la web (para los fijados, que se comparten entre aparatos).
    var webAlbumKey: String { album.map { "a|\(albumArtist ?? artist ?? "")|\($0)" } ?? "d|\(folder ?? "")" }

    /// La intro, si el servidor sabe dónde está.
    var introRange: ClosedRange<Double>? {
        guard let i = intro, i.count == 2, i[1] > i[0] else { return nil }
        return i[0]...i[1]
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

/// Calificación de la familia: % de 👍 entre la persona y sus amigos, y cuántos votaron.
struct Familia: Codable, Hashable { let pct: Int; let n: Int }

/// Un capítulo del archivo: desde qué segundo y su nombre.
struct Chapter: Codable, Hashable { let start: Double; let title: String }

/// «★ 7,8 TMDB · 👍 90 % familia»: las dos calificaciones, si existen.
func ratingsText(_ rating: Double?, _ familia: Familia?) -> String? {
    let parts = [rating.map { "★ " + String(format: "%.1f", $0).replacingOccurrences(of: ".", with: ",") + " TMDB" },
                 familia.map { "👍 \($0.pct) % familia" }].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
}

struct SubtitleInfo: Codable, Hashable {
    let lang: String?
    let label: String?
    /// Venía dentro del video (el servidor lo sacó a texto).
    var embedded: Bool? = nil
    /// Solo las partes en otro idioma (carteles, diálogos en otra lengua).
    var forced: Bool? = nil
}

/// Una pista de audio del video: «n» es el número que se le pide al servidor (?a=n).
struct AudioTrackInfo: Codable, Hashable {
    let n: Int
    let lang: String?
    let label: String
    let `default`: Bool?
}

/// Cómo le gusta ver a cada persona; se guarda en su perfil del servidor (igual en web, Android y Fire TV).
struct VideoPrefs: Codable, Equatable {
    var audioLang: String = ""        // "" = el original de cada película
    var subLang: String = "auto"      // auto | off | es | en | pt | fr
    var subSize: String = "m"         // s | m | l | xl
    var subColor: String = "white"    // white | yellow | cyan | green
    var subBg: String = "shadow"      // none | shadow | box
    var autoNext: Bool = true
    var autoSkipIntro: Bool = false
    /// Subtítulos sin descripciones de sonidos ([música], (risas), ♪…): los limpia el servidor.
    var soloDialogos: Bool = false
    /// Modo cine: tráilers de otras películas de la biblioteca antes de la película (1 a 3).
    var cinema: Bool = false
    var cinemaCount: Int = 2
    /// Realce de diálogos y volumen parejo (el server rearma el audio con ffmpeg).
    var dialogBoost: Bool = false
    /// Pestaña «Clips» (apagada si la persona no la enciende).
    var clipsFeed: Bool = false

    init() {}
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = VideoPrefs()
        audioLang = (try? c.decodeIfPresent(String.self, forKey: .audioLang)) ?? d.audioLang
        subLang = (try? c.decodeIfPresent(String.self, forKey: .subLang)) ?? d.subLang
        subSize = (try? c.decodeIfPresent(String.self, forKey: .subSize)) ?? d.subSize
        subColor = (try? c.decodeIfPresent(String.self, forKey: .subColor)) ?? d.subColor
        subBg = (try? c.decodeIfPresent(String.self, forKey: .subBg)) ?? d.subBg
        autoNext = (try? c.decodeIfPresent(Bool.self, forKey: .autoNext)) ?? d.autoNext
        autoSkipIntro = (try? c.decodeIfPresent(Bool.self, forKey: .autoSkipIntro)) ?? d.autoSkipIntro
        soloDialogos = (try? c.decodeIfPresent(Bool.self, forKey: .soloDialogos)) ?? d.soloDialogos
        cinema = (try? c.decodeIfPresent(Bool.self, forKey: .cinema)) ?? d.cinema
        cinemaCount = min(3, max(1, (try? c.decodeIfPresent(Int.self, forKey: .cinemaCount)) ?? d.cinemaCount))
        dialogBoost = (try? c.decodeIfPresent(Bool.self, forKey: .dialogBoost)) ?? d.dialogBoost
        clipsFeed = (try? c.decodeIfPresent(Bool.self, forKey: .clipsFeed)) ?? d.clipsFeed
    }

    var dict: [String: Any] {
        ["audioLang": audioLang, "subLang": subLang, "subSize": subSize, "subColor": subColor, "subBg": subBg,
         "autoNext": autoNext, "autoSkipIntro": autoSkipIntro, "soloDialogos": soloDialogos,
         "cinema": cinema, "cinemaCount": cinemaCount, "dialogBoost": dialogBoost, "clipsFeed": clipsFeed]
    }
}

/// Lo de la persona que viene con la biblioteca.
struct MeInfo: Codable { let video: VideoPrefs?; let kids: Int?; var needsEmail: Bool? = nil; var needsPin: Bool? = nil
    /// Calidad máxima fuera de casa que puso el administrador ("1080", "720", "480") o nil.
    var calidadMaxima: String? = nil }

/// Filas de recomendaciones del servidor: «Recomendado para ti» y «Porque viste…».
struct RecRow: Codable, Hashable {
    struct Ref: Codable, Hashable { let type: String; let id: String }
    let kind: String
    let title: String
    let titles: [Ref]
}
struct RecsResponse: Codable { let rows: [RecRow] }

/// Miniaturas al adelantar: hojas de cols x rows fotos, una cada «interval» segundos.
struct TrickplayInfo: Codable {
    let ready: Bool
    let interval: Double?
    let width: Double?
    let height: Double?
    let cols: Int?
    let rows: Int?
    let count: Int?
    let sheets: Int?
}

struct ShowInfo: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let year: Int?
    let plot: String?
    let genres: [String]?
    let rating: Double?
    let backdrop: String?
    let age: Int?
    let trailerKey: String?
    let cast: [String]?
    var badges: [String]? = nil
    var familia: Familia? = nil
    /// Extras de la serie (detrás de cámaras, entrevistas…).
    var extras: [MediaItem]? = nil

    enum CodingKeys: String, CodingKey { case id, name, year, plot, genres, rating, backdrop, age, trailerKey, cast, badges, familia, extras }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(.name) ?? "Serie"
        year = c.int(.year)
        plot = c.lenient(.plot)
        genres = c.lenient(.genres)
        rating = c.number(.rating)
        backdrop = c.lenient(.backdrop)
        age = c.int(.age)
        trailerKey = c.lenient(.trailerKey)
        cast = c.lenient(.cast)
        badges = c.lenient(.badges)
        familia = c.lenient(.familia)
        extras = c.lenient(.extras)
    }
}

/// El endpoint de detalles puede devolver películas o resúmenes de series, nunca
/// convertir una serie sin campo kind en una película ficticia.
enum CatalogVideoTitle: Decodable, Identifiable {
    case movie(MediaItem)
    case show(ShowInfo)

    private enum Keys: String, CodingKey { case kind, name, episodeCount }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        if c.contains(.episodeCount), c.contains(.name) {
            self = .show(try ShowInfo(from: decoder))
        } else if try c.decodeIfPresent(String.self, forKey: .kind) == "video" {
            let item = try MediaItem(from: decoder)
            guard !item.isEpisode else {
                throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Se esperaba un título, no un episodio.")
            }
            self = .movie(item)
        } else {
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Tipo de título inválido.")
        }
    }

    var id: String {
        switch self { case .movie(let row): return row.id; case .show(let row): return row.id }
    }
    var key: String {
        switch self { case .movie: return "m:" + id; case .show: return "s:" + id }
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

struct LibraryLightStatus: Decodable {
    let ffmpeg: Bool?
    let requestsPending: Int?
    let optimized: [String: OptimizedJob]?
    let me: MeInfo?
}
struct CatalogRowPatch<Row: Decodable & Identifiable>: Decodable where Row.ID == String {
    let upsert: [Row]
    let order: [String]?

    func applying(to previous: [Row]) throws -> [Row] {
        var rows: [String: Row] = [:]
        var changed = Set<String>()
        for row in previous {
            guard rows.updateValue(row, forKey: row.id) == nil else { throw CatalogDeltaError.invalid }
        }
        for row in upsert {
            guard !row.id.isEmpty, changed.insert(row.id).inserted,
                  order != nil || rows[row.id] != nil else { throw CatalogDeltaError.invalid }
            rows[row.id] = row
        }
        guard let order else { return try previous.map {
            guard let row = rows[$0.id] else { throw CatalogDeltaError.invalid }
            return row
        } }
        var seen = Set<String>()
        let result = try order.map { id -> Row in
            guard seen.insert(id).inserted, let row = rows[id] else { throw CatalogDeltaError.invalid }
            return row
        }
        guard changed.isSubset(of: seen) else { throw CatalogDeltaError.invalid }
        return result
    }
}
enum CatalogDeltaError: Error { case invalid }
struct CatalogDelta: Decodable {
    struct Patch: Decodable {
        let base: String
        let items: CatalogRowPatch<MediaItem>
        let shows: CatalogRowPatch<ShowInfo>
    }
    let catalogDelta: Patch
    let scannedAt: String?
    let seVaPronto: [LeavingSoon]?
    let ffmpeg: Bool?
    let requestsPending: Int?
    let optimized: [String: OptimizedJob]?
    let me: MeInfo?
}
struct LibraryResponse: Codable {
    let scannedAt: String?
    let items: [MediaItem]
    let shows: [ShowInfo]?
    let ffmpeg: Bool?
    let requestsPending: Int?
    /// Versiones livianas (1080p MP4) preparadas en la PC: id -> estado.
    let optimized: [String: OptimizedJob]?
    let me: MeInfo?
    /// «Se va pronto»: lo que el administrador marcó en la limpieza (película o serie y la fecha de salida).
    var seVaPronto: [LeavingSoon]? = nil
}

/// Un título de la fila «Se va pronto». kind: "movie" o "show". hasta: fecha de salida (milisegundos).
struct LeavingSoon: Codable, Hashable {
    let id: String
    let kind: String
    let hasta: Double
    var dateText: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "es_CR")
        f.dateFormat = "d 'de' MMMM"
        return "Se va el \(f.string(from: Date(timeIntervalSince1970: hasta / 1000)))"
    }
}

struct OptimizedJob: Codable { let status: String? }

/// Emisora de radio en vivo (la agrega el administrador en la web). La señal pasa por el servidor.
/// Canal de TV en vivo (señal propia del canal o su canal de YouTube).
/// Un programa de la guía o de un canal propio 24/7 (horas en milisegundos).
struct TvProgram: Codable, Hashable {
    let title: String
    var sub: String? = nil
    let start: Double
    let stop: Double
    var itemId: String? = nil
    var startDate: Date { Date(timeIntervalSince1970: start / 1000) }
    var stopDate: Date { Date(timeIntervalSince1970: stop / 1000) }
}

struct TvChannel: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let number: String?
    let region: String?
    let note: String?
    let logo: String?       // /api/tv/<id>/logo
    let always: Bool        // tiene señal propia: siempre al aire
    let homepage: String?
    /// Guía (XMLTV): lo que pasa ahora y lo que sigue (nil si el server no tiene guía).
    var now: TvProgram? = nil
    var next: TvProgram? = nil
    /// El administrador dejó grabar este canal (solo los de señal propia).
    var grabable: Bool? = nil

    var label: String { number.map { "\(name) · \($0)" } ?? name }
    var subtitle: String {
        if let note { return note }
        if always { return (region != nil && region != "Nacional") ? region! : "Las 24 horas" }
        return "Cuando transmite en YouTube"
    }
}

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
        audioCodec = nil; channels = nil; atmos = nil; size = nil; intro = nil; credits = nil; audioTracks = nil
        age = nil; trailerKey = nil; trailerExt = nil; cast = nil; director = nil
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
    var age: Int? = nil
    var trailerKey: String? = nil
    var cast: [String] = []
    let episodes: [MediaItem]
    var badges: [String] = []
    var familia: Familia? = nil
    var extras: [MediaItem] = []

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
    private(set) var ffmpeg: Bool
    let movies: [MediaItem]
    let shows: [Show]
    let music: [MediaItem]
    let albums: [Album]
    let artists: [String]
    let recentMovies: [MediaItem]
    let recentAlbums: [Album]
    let atmosAlbums: [Album]
    private(set) var requestsPending: Int
    private(set) var livianaReady: Set<String>
    /// Fila «Se va pronto» (solo lo que esta persona puede ver; lo filtra el servidor).
    let leaving: [LeavingSoon]
    private let byId: [String: MediaItem]
    /// Id de cualquier versión (4K, doblada…) -> el título principal.
    private let versionMain: [String: MediaItem]
    private var source: LibraryResponse
    let catalogIdentity = UUID()
    private let showIndex: [String: Show]
    private let albumIndex: [String: Album]
    private let artistIndex: [String: [Album]]
    let songs: [MediaItem]

    static let empty = Library(response: LibraryResponse(scannedAt: nil, items: [], shows: [], ffmpeg: false, requestsPending: nil, optimized: nil, me: nil))

    init(response r: LibraryResponse) {
        source = r
        items = r.items
        ffmpeg = r.ffmpeg ?? false
        requestsPending = r.requestsPending ?? 0
        leaving = r.seVaPronto ?? []
        livianaReady = Set((r.optimized ?? [:]).filter { $0.value.status == "done" }.keys)
        byId = Dictionary(r.items.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        versionMain = Dictionary(r.items.flatMap { m in (m.versions ?? []).map { ($0.id, m) } }, uniquingKeysWith: { a, _ in a })
        let videos = r.items.filter { $0.isVideo }
        movies = videos.filter { !$0.isEpisode }.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        recentMovies = Array(videos.filter { !$0.isEpisode }.sorted { ($0.mtime ?? 0) > ($1.mtime ?? 0) }.prefix(20))

        let info = Dictionary((r.shows ?? []).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        shows = Dictionary(grouping: videos.filter { $0.isEpisode }, by: { $0.showId! })
            .map { id, eps in
                let i = info[id]
                return Show(id: id, name: i?.name ?? eps[0].showName ?? "Serie", year: i?.year, plot: i?.plot,
                            genres: i?.genres ?? [], rating: i?.rating, age: i?.age, trailerKey: i?.trailerKey, cast: i?.cast ?? [],
                            episodes: eps.sorted { (($0.season ?? 0), ($0.episode ?? 0)) < (($1.season ?? 0), ($1.episode ?? 0)) },
                            badges: i?.badges ?? [], familia: i?.familia, extras: i?.extras ?? [])
            }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }

        showIndex = Dictionary(shows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        music = r.items.filter { $0.isAudio }
        songs = music.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        albums = Dictionary(grouping: music, by: { $0.albumKey })
            .map { key, tracks in
                let sorted = tracks.sorted { (($0.disc ?? 1), ($0.track ?? 999), $0.title) < (($1.disc ?? 1), ($1.track ?? 999), $1.title) }
                return Album(id: key, title: sorted[0].albumName, artist: sorted[0].artistName,
                             year: sorted.compactMap { $0.year }.first, tracks: sorted)
            }
            .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        artists = Array(Set(music.map { $0.artistName })).sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
        atmosAlbums = albums.filter { $0.isAtmos }
        albumIndex = Dictionary(albums.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        artistIndex = Dictionary(grouping: albums, by: { $0.artist })
        recentAlbums = albums.map { (album: $0, newest: $0.tracks.reduce(0.0) { max($0, $1.mtime ?? 0) }) }
            .sorted { $0.newest > $1.newest }.prefix(12).map { $0.album }
    }

    func applying(_ delta: CatalogDelta, base: String) throws -> LibraryResponse {
        guard delta.catalogDelta.base == base else { throw CatalogDeltaError.invalid }
        return LibraryResponse(scannedAt: delta.scannedAt,
            items: try delta.catalogDelta.items.applying(to: source.items),
            shows: try delta.catalogDelta.shows.applying(to: source.shows ?? []),
            ffmpeg: delta.ffmpeg, requestsPending: delta.requestsPending,
            optimized: delta.optimized, me: delta.me, seVaPronto: delta.seVaPronto)
    }

    var lightStatus: LibraryLightStatus {
        LibraryLightStatus(ffmpeg: source.ffmpeg, requestsPending: source.requestsPending, optimized: source.optimized, me: source.me)
    }
    /// Conserva las colecciones e índices cuando el servidor solo manda estado.
    func applying(_ light: LibraryLightStatus) -> Library {
        var copy = self
        copy.ffmpeg = light.ffmpeg ?? false
        copy.requestsPending = light.requestsPending ?? 0
        copy.livianaReady = Set((light.optimized ?? [:]).filter { $0.value.status == "done" }.keys)
        copy.source = LibraryResponse(scannedAt: source.scannedAt, items: source.items, shows: source.shows,
                                      ffmpeg: light.ffmpeg, requestsPending: light.requestsPending,
                                      optimized: light.optimized, me: light.me, seVaPronto: source.seVaPronto)
        return copy
    }

    /// Busca por id; el id de otra versión del título lleva al título principal.
    func item(_ id: String) -> MediaItem? { byId[id] ?? versionMain[id] }
    /// El título principal de una versión (o el mismo).
    func main(of it: MediaItem) -> MediaItem { versionMain[it.id] ?? byId[it.id] ?? it }
    /// Ids de todas las versiones de un título (comparten un solo progreso).
    func versionIds(_ id: String) -> [String] {
        let ids = (item(id)?.versions ?? []).map(\.id)
        return ids.isEmpty ? [id] : ids
    }
    /// La misma biblioteca con solo algunos elementos (p. ej. la música de "Mi biblioteca").
    func filtered(_ keep: (MediaItem) -> Bool) -> Library {
        Library(response: LibraryResponse(scannedAt: source.scannedAt, items: items.filter(keep), shows: source.shows,
                                          ffmpeg: source.ffmpeg, requestsPending: source.requestsPending, optimized: source.optimized, me: source.me,
                                          seVaPronto: source.seVaPronto))
    }
    /// Una biblioteca armada con otros elementos (p. ej. lo descargado en el aparato).
    func with(items more: [MediaItem]) -> Library {
        Library(response: LibraryResponse(scannedAt: source.scannedAt, items: more, shows: source.shows,
                                          ffmpeg: source.ffmpeg, requestsPending: source.requestsPending, optimized: source.optimized, me: source.me,
                                          seVaPronto: source.seVaPronto))
    }
    func show(_ id: String) -> Show? { showIndex[id] }
    func album(_ id: String) -> Album? { albumIndex[id] }
    func albums(by artist: String) -> [Album] { artistIndex[artist] ?? [] }
}

/// Perfil de la pantalla "¿Quién está viendo?".
struct UserProfile: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let color: String?
    let theme: String?
    let isAdmin: Bool?
    let hasPin: Bool?
    /// Perfil infantil: edad máxima (7, 12 o 16); 0 o nil = adulto.
    var kids: Int? = nil
    /// Foto de perfil: ruta relativa (/api/users/<id>/avatar?v=…) o nil.
    let avatar: String?
    /// Al entrar: le falta el correo o el PIN (sale la ventana para ponerlos).
    var email: String? = nil
    var needsEmail: Bool? = nil
    var needsPin: Bool? = nil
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
    /// Quitado de «Continuar viendo» (el minuto se guarda).
    var hidden: Bool? = nil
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
    /// Importada de otro servicio: canciones que todavía no están en TicoVibes (entran solas cuando llegan).
    var pending: [PendingSong]?
    var importedFrom: String?
}

/// Canción de una playlist importada que aún no está en la biblioteca.
struct PendingSong: Codable, Hashable { let title: String; let artist: String? }

/// Abre una playlist desde Biblioteca (se busca por id para ver siempre lo último guardado).
struct PlaylistRef: Hashable { let id: String }

/// Canciones que se quieren agregar a una playlist (abre la hoja para elegir cuál).
struct PlaylistPick: Identifiable { let id = UUID(); let songs: [String] }
