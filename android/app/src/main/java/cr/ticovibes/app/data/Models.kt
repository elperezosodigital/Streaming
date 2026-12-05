package cr.ticovibes.app.data

import org.json.JSONObject

/**
 * Un archivo de la biblioteca, tal como lo devuelve GET /api/library.
 *
 * Campos confirmados en el servidor actual: id, kind, title, folder, ext, mime, size, mtime, needsTranscode.
 * SUPOSICIÓN: series, season, episode, year, poster y overview son opcionales; si el servidor
 * los agrega más adelante (metadatos estilo Jellyfin) la app los usa, y si no, los deduce del nombre.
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
    val series: String?,
    val season: Int?,
    val episode: Int?,
    val year: Int?,
    val poster: String?,
    val overview: String?,
) {
    val isVideo get() = kind == "video"
    val isAudio get() = kind == "audio"
    val isEpisode get() = isVideo && series != null

    companion object {
        private val SXXEYY = Regex("""[Ss](\d{1,2})\s*[Ee](\d{1,3})""")
        private val NXNN = Regex("""\b(\d{1,2})x(\d{2,3})\b""")
        private val SEASON_DIR = Regex("""(?i)^(temporada|season|t|s)\s*(\d{1,2})$""")
        private val YEAR = Regex("""[(\[ ]((19|20)\d{2})[)\] ]?""")

        fun fromJson(o: JSONObject): MediaItem {
            val title = o.optString("title")
            val folder = o.optString("folder")
            val kind = o.optString("kind", "video")
            var series = o.optStringOrNull("series")
            var season = o.optIntOrNull("season")
            var episode = o.optIntOrNull("episode")

            // Deducción por nombre si el servidor no manda metadatos de serie.
            if (series == null && kind == "video") {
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
                season = season,
                episode = episode,
                year = o.optIntOrNull("year") ?: YEAR.find(title)?.groupValues?.get(1)?.toIntOrNull(),
                poster = o.optStringOrNull("poster"),
                overview = o.optStringOrNull("overview"),
            )
        }
    }
}

data class Library(val scannedAt: String?, val items: List<MediaItem>, val ffmpeg: Boolean) {
    val videos by lazy { items.filter { it.isVideo } }
    val movies by lazy { videos.filter { !it.isEpisode } }
    val episodes by lazy { videos.filter { it.isEpisode } }
    val music by lazy { items.filter { it.isAudio } }
    val recent by lazy { videos.sortedByDescending { it.mtime }.take(30) }

    /** Series agrupadas por nombre, con episodios en orden de temporada y capítulo. */
    val series: Map<String, List<MediaItem>> by lazy {
        episodes.groupBy { it.series!! }
            .mapValues { (_, eps) -> eps.sortedWith(compareBy({ it.season ?: 0 }, { it.episode ?: 0 }, { it.title })) }
            .toSortedMap(String.CASE_INSENSITIVE_ORDER)
    }

    /** Música agrupada por carpeta (Artista / Álbum). */
    val albums: Map<String, List<MediaItem>> by lazy {
        music.groupBy { it.folder }.toSortedMap(String.CASE_INSENSITIVE_ORDER)
    }

    fun byId(id: String) = items.firstOrNull { it.id == id }

    companion object {
        fun fromJson(o: JSONObject): Library {
            val arr = o.optJSONArray("items")
            val list = buildList {
                if (arr != null) for (i in 0 until arr.length()) add(MediaItem.fromJson(arr.getJSONObject(i)))
            }
            return Library(o.optStringOrNull("scannedAt"), list, o.optBoolean("ffmpeg"))
        }
    }
}

internal fun JSONObject.optStringOrNull(key: String): String? =
    if (has(key) && !isNull(key)) optString(key).ifBlank { null } else null

internal fun JSONObject.optIntOrNull(key: String): Int? =
    if (has(key) && !isNull(key)) optInt(key) else null
