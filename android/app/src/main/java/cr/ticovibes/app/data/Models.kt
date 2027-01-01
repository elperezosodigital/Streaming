package cr.ticovibes.app.data

import org.json.JSONObject

/**
 * Un archivo de la biblioteca, tal como lo devuelve GET /api/library.
 *
 * Campos del servidor: id, kind, category (movie|show|music), title, folder, ext, mime, size, mtime,
 * needsTranscode, year, plot, duration, subtitles[], y en series showId, showName, season, episode;
 * en música artist y album. Si falta algún dato de serie (servidor viejo), se deduce del nombre.
 */
data class MediaItem(
    val id: String,
    val kind: String, // "video" | "audio"
    val title: String,
    val folder: String,
    val ext: String,
    val mime: String,
    val size: Long,
    val mtime: Long,
    val needsTranscode: Boolean,
    val series: String?,      // nombre de la serie
    val seriesKey: String?,   // showId del servidor (o el nombre si no viene)
    val season: Int?,
    val episode: Int?,
    val year: Int?,
    val poster: String?,
    val overview: String?,
    val artist: String? = null,
    val album: String? = null,
    val durationSec: Long = 0,
    val subtitles: List<Subtitle> = emptyList(),
    val genres: List<String> = emptyList(),
    val rating: Double? = null,
    val backdrop: String? = null,
    val audioCodec: String? = null,
    val channels: Int? = null,
    val atmos: Boolean = false,
    /** Series: la intro [inicio, fin] y el segundo en que empiezan los créditos (los marca el servidor). */
    val intro: Pair<Double, Double>? = null,
    val credits: Double? = null,
    /** Idiomas del audio (solo si hay más de uno) e idioma del audio principal. */
    val audioTracks: List<AudioTrack> = emptyList(),
    val audioLang: String? = null,
    /** Películas: edad recomendada, tráiler (archivo propio o YouTube), reparto y director. */
    val age: Int? = null,
    val trailerKey: String? = null,
    val tagline: String? = null,
    val trailerExt: String? = null,
    val cast: List<String> = emptyList(),
    val director: String? = null,
    /** Otras versiones del mismo título (4K, 1080p, doblada…), la principal primero. Vacío si hay una sola. */
    val versions: List<MediaItem> = emptyList(),
    /** Nombre de esta versión («4K», «Doblada», «Edición del director»). */
    val versionLabel: String? = null,
    /** Extras para ver desde la ficha (escenas eliminadas, detrás de cámaras…) y su tipo. */
    val extras: List<MediaItem> = emptyList(),
    val extraType: String? = null,
    /** Insignias del póster: 4K, HDR, Dolby Vision, Atmos, Nuevo. */
    val badges: List<String> = emptyList(),
    /** Calificación de la familia (la persona y sus amigos): % de 👍 y cuántos votaron. */
    val familyPct: Int? = null,
    val familyVotes: Int = 0,
    /** Saga de TMDB a la que pertenece. */
    val collectionId: Int? = null,
    val collectionName: String? = null,
    /** Capítulos con nombre (para verlos al adelantar). */
    val chapters: List<Chapter> = emptyList(),
    /** Volumen parejo (EBU R128): cuánto bajar esta canción y todo su álbum, en dB (lo mide el servidor). */
    val gainDb: Double? = null,
    val albumGainDb: Double? = null,
    /** Música: tempo, tono (rueda Camelot, p. ej. «8A») y el segundo donde baja el volumen al final
     *  (lo mide el servidor al analizar). Para el modo DJ. */
    val bpm: Double? = null,
    val camelot: String? = null,
    val fadeAt: Double? = null,
    /** Id del álbum en las consultas de catálogo (solo viene al pedir la canción por id). */
    val catalogAlbum: String? = null,
) {
    val isVideo get() = kind == "video"
    /** La misma clave de álbum que usa la web (para los fijados, que se comparten entre aparatos). */
    val webAlbumKey get() = album?.let { "a|${artist ?: ""}|$it" } ?: "d|$folder"
    val isAudio get() = kind == "audio"
    val isEpisode get() = isVideo && series != null

    /** El mismo formato que manda el servidor, para guardar descargas y armar la biblioteca sin conexión. */
    fun toJson(posterOverride: String? = poster): JSONObject = JSONObject().apply {
        put("id", id); put("kind", kind); put("title", title); put("folder", folder)
        put("ext", ext); put("mime", mime); put("size", size); put("mtime", mtime.toDouble())
        put("needsTranscode", needsTranscode)
        put("category", if (isAudio) "music" else if (isEpisode) "show" else "movie")
        series?.let { put("showName", it) }; seriesKey?.let { put("showId", it) }
        season?.let { put("season", it) }; episode?.let { put("episode", it) }
        year?.let { put("year", it) }; posterOverride?.let { put("poster", it) }
        overview?.let { put("plot", it) }; artist?.let { put("artist", it) }; album?.let { put("album", it) }
        if (durationSec > 0) put("duration", durationSec)
        put("atmos", atmos); audioCodec?.let { put("audioCodec", it) }
        put("subtitles", org.json.JSONArray().apply { subtitles.forEach { put(JSONObject().put("lang", it.lang ?: "").put("label", it.label).put("forced", it.forced)) } })
        intro?.let { put("intro", org.json.JSONArray().put(it.first).put(it.second)) }
        credits?.let { put("credits", it) }
        audioLang?.let { put("audioLang", it) }
        put("genres", org.json.JSONArray(genres)); rating?.let { put("rating", it) }
        gainDb?.let { put("gainDb", it) }; albumGainDb?.let { put("albumGainDb", it) }
        bpm?.let { put("bpm", it) }; camelot?.let { put("camelot", it) }; fadeAt?.let { put("fadeAt", it) }
    }

    companion object {
        private val SXXEYY = Regex("""[Ss](\d{1,2})\s*[Ee](\d{1,3})""")
        private val NXNN = Regex("""\b(\d{1,2})x(\d{2,3})\b""")
        private val SEASON_DIR = Regex("""(?i)^(temporada|season|t|s)\s*(\d{1,2})$""")
        private val YEAR = Regex("""[(\[ ]((19|20)\d{2})[)\] ]?""")

        fun fromJson(o: JSONObject): MediaItem {
            val title = o.optString("title")
            val folder = o.optString("folder")
            val kind = o.optString("kind", "video")
            val showId = o.optStringOrNull("showId")
            var series = o.optStringOrNull("showName") ?: o.optStringOrNull("series")
            var season = o.optIntOrNull("season")
            var episode = o.optIntOrNull("episode")

            // Deducción por nombre si el servidor no manda metadatos de serie.
            if (series == null && kind == "video" && o.optString("category") != "movie") {
                val m = SXXEYY.find(title) ?: NXNN.find(title)
                val parts = folder.split(" / ").map { it.trim() }.filter { it.isNotEmpty() }
                val seasonIdx = parts.indexOfFirst { SEASON_DIR.matches(it) }
                if (m != null || seasonIdx >= 0) {
                    series = when {
                        seasonIdx > 0 -> parts[seasonIdx - 1]
                        parts.isNotEmpty() && seasonIdx != 0 -> parts.first()
                        m != null -> title.substring(0, m.range.first).trim(' ', '-', '.')
                        else -> null
                    }?.ifBlank { null }
                    season = season ?: m?.groupValues?.get(1)?.toIntOrNull()
                        ?: parts.getOrNull(seasonIdx)?.let { SEASON_DIR.find(it)?.groupValues?.get(2)?.toIntOrNull() }
                    episode = episode ?: m?.groupValues?.get(2)?.toIntOrNull()
                }
            }

            return MediaItem(
                id = o.getString("id"),
                kind = kind,
                title = title,
                folder = folder,
                ext = o.optString("ext"),
                mime = o.optString("mime"),
                size = o.optLong("size"),
                mtime = o.optDouble("mtime", 0.0).toLong(),
                needsTranscode = o.optBoolean("needsTranscode"),
                series = series,
                seriesKey = showId ?: series,
                season = season,
                episode = episode,
                year = o.optIntOrNull("year") ?: YEAR.find(title)?.groupValues?.get(1)?.toIntOrNull(),
                // El servidor sirve carátulas en /art/:id (404 si no hay).
                poster = o.optStringOrNull("poster") ?: "/art/${o.getString("id")}",
                overview = o.optStringOrNull("plot") ?: o.optStringOrNull("overview"),
                artist = o.optStringOrNull("albumArtist") ?: o.optStringOrNull("artist"),
                album = o.optStringOrNull("album"),
                durationSec = o.optLong("duration", 0L),
                subtitles = o.optJSONArray("subtitles")?.let { a ->
                    (0 until a.length()).map { i ->
                        val so = a.getJSONObject(i)
                        Subtitle(i, so.optStringOrNull("lang"), so.optString("label", "Subtítulo ${i + 1}"), so.optBoolean("forced"))
                    }
                } ?: emptyList(),
                genres = o.genres(),
                rating = o.optDouble("rating").takeIf { !it.isNaN() && it > 0 },
                backdrop = o.optStringOrNull("backdrop"),
                audioCodec = o.optStringOrNull("audioCodec"),
                channels = o.optIntOrNull("channels"),
                atmos = o.optBoolean("atmos"),
                intro = o.optJSONArray("intro")?.takeIf { it.length() == 2 }?.let { it.optDouble(0) to it.optDouble(1) }
                    ?.takeIf { !it.first.isNaN() && !it.second.isNaN() && it.second > it.first },
                credits = o.optDouble("credits").takeIf { !it.isNaN() },
                audioTracks = o.optJSONArray("audioTracks")?.let { a ->
                    (0 until a.length()).map { i -> a.getJSONObject(i).let { t -> AudioTrack(t.optInt("n"), t.optStringOrNull("lang"), t.optString("label")) } }
                } ?: emptyList(),
                audioLang = o.optStringOrNull("audioLang"),
                age = o.optIntOrNull("age"),
                trailerKey = o.optStringOrNull("trailerKey"),
                tagline = o.optStringOrNull("tagline"),
                trailerExt = o.optStringOrNull("trailerExt"),
                cast = o.strings("cast"),
                director = o.optStringOrNull("director"),
                versions = o.optJSONArray("versions")?.let { a -> (0 until a.length()).map { i -> fromJson(a.getJSONObject(i)) } } ?: emptyList(),
                versionLabel = o.optStringOrNull("versionLabel"),
                extras = o.optJSONArray("extras")?.let { a -> (0 until a.length()).map { i -> fromJson(a.getJSONObject(i)) } } ?: emptyList(),
                extraType = o.optStringOrNull("extraType"),
                badges = o.strings("badges"),
                familyPct = o.optJSONObject("familia")?.optIntOrNull("pct"),
                familyVotes = o.optJSONObject("familia")?.optInt("n") ?: 0,
                collectionId = o.optIntOrNull("collectionId"),
                collectionName = o.optStringOrNull("collectionName"),
                chapters = o.optJSONArray("chapters")?.let { a ->
                    (0 until a.length()).mapNotNull { i -> a.optJSONObject(i)?.let { c -> Chapter(c.optDouble("start", 0.0), c.optString("title")) } }
                        .filter { it.title.isNotBlank() }
                } ?: emptyList(),
                gainDb = o.optDouble("gainDb").takeIf { !it.isNaN() },
                albumGainDb = o.optDouble("albumGainDb").takeIf { !it.isNaN() },
                bpm = o.optDouble("bpm").takeIf { !it.isNaN() && it > 0 },
                camelot = o.optStringOrNull("camelot"),
                fadeAt = o.optDouble("fadeAt").takeIf { !it.isNaN() && it > 0 },
                catalogAlbum = o.optJSONObject("catalogAlbum")?.optStringOrNull("id"),
            )
        }
    }
}

/** Un capítulo del archivo: desde qué segundo y su nombre. */
data class Chapter(val start: Double, val title: String)

data class Subtitle(val index: Int, val lang: String?, val label: String, val forced: Boolean = false)

/** Datos de una serie (lista "shows" del servidor). */
data class Show(
    val id: String,
    val name: String,
    val year: Int?,
    val plot: String?,
    val episodes: List<MediaItem>,
    val genres: List<String> = emptyList(),
    val rating: Double? = null,
    val backdrop: String? = null,
    val age: Int? = null,
    val trailerKey: String? = null,
    val tagline: String? = null,
    val cast: List<String> = emptyList(),
    val badges: List<String> = emptyList(),
    val familyPct: Int? = null,
    val familyVotes: Int = 0,
    /** Extras de la serie (detrás de cámaras, entrevistas…). */
    val extras: List<MediaItem> = emptyList(),
    val episodeCount: Int? = null,
    val seasonCount: Int? = null,
    /** Cuándo llegó lo último (en el resumen lo manda el servidor). */
    val mtime: Long = 0,
) {
    companion object {
        /** Datos de la serie (o su resumen) más los episodios que se tengan. */
        fun fromJson(id: String, info: JSONObject?, episodes: List<MediaItem> = emptyList()) = Show(
            id = id,
            name = info?.optStringOrNull("name") ?: episodes.firstOrNull()?.series ?: "Serie",
            year = info?.optIntOrNull("year"),
            plot = info?.optStringOrNull("plot"),
            episodes = episodes.sortedWith(compareBy({ it.season ?: 0 }, { it.episode ?: 0 }, { it.title })),
            genres = info?.genres() ?: emptyList(),
            rating = info?.optDouble("rating")?.takeIf { !it.isNaN() && it > 0 },
            backdrop = info?.optStringOrNull("backdrop"),
            age = info?.optIntOrNull("age"),
            trailerKey = info?.optStringOrNull("trailerKey"),
            tagline = info?.optStringOrNull("tagline"),
            cast = info?.strings("cast") ?: emptyList(),
            badges = info?.strings("badges") ?: emptyList(),
            familyPct = info?.optJSONObject("familia")?.optIntOrNull("pct"),
            familyVotes = info?.optJSONObject("familia")?.optInt("n") ?: 0,
            extras = info?.optJSONArray("extras")?.let { a -> (0 until a.length()).map { i -> MediaItem.fromJson(a.getJSONObject(i)) } } ?: emptyList(),
            episodeCount = info?.optIntOrNull("episodeCount"),
            seasonCount = info?.optIntOrNull("seasonCount"),
            mtime = info?.optDouble("mtime", 0.0)?.toLong() ?: 0L,
        )
    }
}

/** Un título de la fila «Se va pronto». kind: "movie" o "show". hasta: fecha de salida (milisegundos). */
data class LeavingSoon(val id: String, val kind: String, val hasta: Long) {
    val dateText: String
        get() = "Se va el " + java.text.SimpleDateFormat("d 'de' MMMM", java.util.Locale("es", "CR")).format(java.util.Date(hasta))
}

/** Filas de recomendaciones del servidor: «Recomendado para ti» y «Porque viste…» (type movie|show). */
data class RecRow(val kind: String, val title: String, val titles: List<Pair<String, String>>)

data class Library(
    val scannedAt: String?,
    val items: List<MediaItem>,
    val ffmpeg: Boolean,
    private val showInfo: Map<String, JSONObject> = emptyMap(),
    /** Preferencias de video de la persona (vienen con la biblioteca). */
    val meVideo: JSONObject? = null,
    /** Fila «Se va pronto» (lo marcado por el administrador; el servidor ya filtró lo que esta persona ve). */
    val leaving: List<LeavingSoon> = emptyList(),
    /** Solo el Inicio acotado: lo demás se pide por id y queda en [memory]. */
    val catalogOnly: Boolean = false,
    val memory: CatalogMemory? = null,
    /** Géneros de películas y series, del más al menos usado (con el arranque liviano los cuenta el servidor). */
    val catalogGenres: List<String> = emptyList(),
    /** Cuántas películas, series y canciones hay en total; null = contarlas aquí. */
    val catalogCounts: Triple<Int, Int, Int>? = null,
) {
    /** Para las pantallas que recuerdan algo calculado con [byId]: cambia cuando llega lo que faltaba. */
    val revision: Int get() = memory?.revision ?: 0

    val videos by lazy { items.filter { it.isVideo } }
    val movies by lazy { videos.filter { !it.isEpisode } }
    val episodes by lazy { videos.filter { it.isEpisode } }
    val music by lazy { items.filter { it.isAudio } }
    val recent by lazy { videos.sortedByDescending { it.mtime }.take(30) }

    /** Series por id, ordenadas por nombre, con episodios en orden de temporada y capítulo. */
    val series: Map<String, Show> by lazy {
        val grouped = episodes.groupBy { it.seriesKey!! }
        (grouped.keys + showInfo.keys).distinct()
            .map { key -> key to Show.fromJson(key, showInfo[key], grouped[key].orEmpty()) }
            .sortedBy { it.second.name.lowercase() }
            .toMap(LinkedHashMap())
    }

    /** Música agrupada por carpeta (Artista / Álbum). */
    val albums: Map<String, List<MediaItem>> by lazy {
        music.groupBy { it.folder }.toSortedMap(String.CASE_INSENSITIVE_ORDER)
    }

    /** Id de cualquier versión (4K, doblada…) -> el título principal. */
    private val versionMain: Map<String, MediaItem> by lazy { items.flatMap { m -> m.versions.map { it.id to m } }.toMap() }

    private val itemIndex: Map<String, MediaItem> by lazy {
        buildMap { for (item in items) if (!containsKey(item.id)) put(item.id, item) }
    }

    /** Busca por id; el id de otra versión del título lleva al título principal. */
    fun byId(id: String): MediaItem? = itemIndex[id] ?: versionMain[id] ?: memory?.item(id)

    /** La serie con episodios si se tiene; si no, su resumen. */
    fun show(id: String?): Show? {
        if (id == null) return null
        val here = series[id]
        return if (here != null && here.episodes.isNotEmpty()) here else memory?.show(id) ?: here
    }

    /** Ids de todas las versiones de un título (comparten un solo progreso). */
    fun versionIds(id: String): List<String> = byId(id)?.versions?.map { it.id }?.ifEmpty { null } ?: listOf(id)

    // Actualiza solo los modelos que cambiaron, conservando el orden original cuando no hay altas/bajas.
    fun applyingDelta(body: JSONObject, expectedTag: String): Library {
        val patch = body.getJSONObject("catalogDelta")
        require(patch.getString("base") == expectedTag)
        fun <T> applyRows(old: List<T>, part: JSONObject, id: (T) -> String, parse: (JSONObject) -> T): List<T> {
            val rows = old.associateBy(id).toMutableMap()
            require(rows.size == old.size)
            val changed = mutableSetOf<String>()
            val upserts = part.getJSONArray("upsert")
            val ordered = !part.isNull("order")
            for (i in 0 until upserts.length()) {
                val item = parse(upserts.getJSONObject(i))
                val key = id(item)
                require(key.isNotEmpty() && changed.add(key) && (ordered || rows.containsKey(key)))
                rows[key] = item
            }
            if (!ordered) return old.map { rows.getValue(id(it)) }
            val order = part.getJSONArray("order")
            val seen = mutableSetOf<String>()
            val result = (0 until order.length()).map {
                val key = order.getString(it)
                require(seen.add(key))
                rows.getValue(key)
            }
            require(seen.containsAll(changed))
            return result
        }
        val nextItems = applyRows(items, patch.getJSONObject("items"), { it.id }, { MediaItem.fromJson(it) })
        val nextShows = applyRows(showInfo.values.toList(), patch.getJSONObject("shows"), { it.getString("id") }, { it })
        val lv = body.optJSONArray("seVaPronto")
        val nextLeaving = if (lv == null) emptyList() else (0 until lv.length()).map { i ->
            lv.getJSONObject(i).let { LeavingSoon(it.optString("id"), it.optString("kind"), it.optLong("hasta")) }
        }
        return Library(body.optStringOrNull("scannedAt"), nextItems, body.optBoolean("ffmpeg"),
            nextShows.associateBy { it.getString("id") }, body.optJSONObject("me")?.optJSONObject("video"), nextLeaving)
    }

    companion object {
        fun fromJson(o: JSONObject): Library {
            val arr = o.optJSONArray("items")
            val list = buildList {
                if (arr != null) for (i in 0 until arr.length()) add(MediaItem.fromJson(arr.getJSONObject(i)))
            }
            val shows = o.optJSONArray("shows")
            val info = buildMap {
                if (shows != null) for (i in 0 until shows.length()) shows.getJSONObject(i).let { put(it.optString("id"), it) }
            }
            val lv = o.optJSONArray("seVaPronto")
            val leaving = buildList {
                if (lv != null) for (i in 0 until lv.length()) lv.getJSONObject(i).let { add(LeavingSoon(it.optString("id"), it.optString("kind"), it.optLong("hasta"))) }
            }
            return Library(o.optStringOrNull("scannedAt"), list, o.optBoolean("ffmpeg"), info, o.optJSONObject("me")?.optJSONObject("video"), leaving)
        }
    }
}

internal fun JSONObject.optStringOrNull(key: String): String? =
    if (has(key) && !isNull(key)) optString(key).ifBlank { null } else null

internal fun JSONObject.genres(): List<String> =
    optJSONArray("genres")?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotBlank() } } ?: emptyList()

internal fun JSONObject.strings(key: String): List<String> =
    optJSONArray(key)?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotBlank() } } ?: emptyList()

internal fun JSONObject.optIntOrNull(key: String): Int? =
    if (has(key) && !isNull(key)) optInt(key) else null

/** Playlist de un usuario: nombre y canciones en orden (ids). Cada persona tiene las suyas. */
/**
 * Playlist de un usuario. shared = la comparte con la casa (todos pueden agregar). En las de otra persona
 * vienen owner/ownerName. addedByName: quién agregó cada canción (id de la canción -> nombre).
 */
data class Playlist(
    val id: String, val name: String, val songs: List<String>,
    val shared: Boolean = false, val owner: String? = null, val ownerName: String? = null,
    val addedByName: Map<String, String> = emptyMap(),
    /** Importada de otro servicio: cuántas canciones aún no están en TicoVibes (entran solas al llegar) y de dónde vino. */
    val pendingCount: Int = 0, val importedFrom: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject): Playlist {
            val a = o.optJSONArray("songs")
            val by = o.optJSONObject("addedByName")
            return Playlist(o.optString("id"), o.optString("name"), if (a == null) emptyList() else (0 until a.length()).map { a.optString(it) },
                o.optBoolean("shared"), o.optString("owner").ifEmpty { null }, o.optString("ownerName").ifEmpty { null },
                by?.keys()?.asSequence()?.associateWith { by.optString(it) } ?: emptyMap(),
                o.optJSONArray("pending")?.length() ?: 0, o.optString("importedFrom").ifEmpty { null })
        }
    }
}

// ---------- Podcasts y audiolibros ----------
/** Capítulo adentro de un archivo (libros de un solo archivo): dónde empieza, en segundos. */
data class BookChapter(val start: Double, val title: String?)
data class BookTrack(val n: Int, val title: String, val duration: Double?, val chapters: List<BookChapter>? = null)
data class AudioBook(val id: String, val title: String, val author: String?, val cover: Boolean, val duration: Double?, val tracks: List<BookTrack>) {
    companion object {
        fun fromJson(o: JSONObject): AudioBook {
            val a = o.optJSONArray("tracks")
            return AudioBook(o.optString("id"), o.optString("title"), o.optStringOrNull("author"), o.optBoolean("cover"),
                o.optDouble("duration").takeIf { !it.isNaN() },
                (0 until (a?.length() ?: 0)).map { i -> a!!.getJSONObject(i).let { BookTrack(it.optInt("n"), it.optString("title"), it.optDouble("duration").takeIf { d -> !d.isNaN() },
                    it.optJSONArray("chapters")?.let { c -> (0 until c.length()).map { j -> c.getJSONObject(j).let { ch -> BookChapter(ch.optDouble("start", 0.0), ch.optStringOrNull("title")) } } }) } })
        }
    }
}
data class PodcastEpisode(val id: String, val title: String, val date: Long?, val duration: Double?, val description: String?, val image: String?)
data class PodcastFeed(val id: String, val title: String, val author: String?, val description: String?, val image: String?, val episodes: List<PodcastEpisode>) {
    companion object {
        fun fromJson(o: JSONObject): PodcastFeed {
            val a = o.optJSONArray("episodes")
            return PodcastFeed(o.optString("id"), o.optString("title"), o.optStringOrNull("author"), o.optStringOrNull("description"), o.optStringOrNull("image"),
                (0 until (a?.length() ?: 0)).map { i -> a!!.getJSONObject(i).let {
                    PodcastEpisode(it.optString("id"), it.optString("title"), if (it.isNull("date")) null else it.optLong("date"),
                        it.optDouble("duration").takeIf { d -> !d.isNaN() }, it.optStringOrNull("description"), it.optStringOrNull("image"))
                } })
        }
    }
}
data class PodcastResult(val feedUrl: String, val title: String, val author: String?, val image: String?)
data class ListenProgress(val pos: Double, val dur: Double?, val done: Boolean, val track: Int?)
