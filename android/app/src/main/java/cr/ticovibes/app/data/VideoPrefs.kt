package cr.ticovibes.app.data

import org.json.JSONObject

/**
 * Cómo le gusta ver a cada persona: idioma del audio y de los subtítulos, cómo se ven los subtítulos,
 * si el siguiente episodio empieza solo y si las intros se saltan solas. Se guarda en su perfil del servidor
 * (PUT /api/me {video}), así vale igual en la web, el iPhone, Android y la Fire TV.
 */
data class VideoPrefs(
    val audioLang: String = "",       // "" = el original de cada película
    val subLang: String = "auto",     // auto | off | es | en | pt | fr
    val subSize: String = "m",        // s | m | l | xl
    val subColor: String = "white",   // white | yellow | cyan | green
    val subBg: String = "shadow",     // none | shadow | box
    val autoNext: Boolean = true,
    val autoSkipIntro: Boolean = false,
    /** Subtítulos sin descripciones de sonidos ([música], (risas), ♪…): los limpia el servidor. */
    val soloDialogos: Boolean = false,
    /** Modo cine: tráilers de otras películas de la biblioteca antes de la película (1 a 3). */
    val cinema: Boolean = false,
    val cinemaCount: Int = 2,
    /** Realce de diálogos y volumen parejo (el server rearma el audio con ffmpeg). */
    val dialogBoost: Boolean = false,
    /** Pestaña «Clips» del celular (apagada si no la enciende). */
    val clipsFeed: Boolean = false,
) {
    fun toJson(): JSONObject = JSONObject().put("audioLang", audioLang).put("subLang", subLang).put("subSize", subSize)
        .put("subColor", subColor).put("subBg", subBg).put("autoNext", autoNext).put("autoSkipIntro", autoSkipIntro)
        .put("soloDialogos", soloDialogos)
        .put("cinema", cinema).put("cinemaCount", cinemaCount).put("dialogBoost", dialogBoost).put("clipsFeed", clipsFeed)

    /** Tamaño de la letra respecto del normal. */
    val sizeScale get() = when (subSize) { "s" -> 0.8f; "l" -> 1.3f; "xl" -> 1.6f; else -> 1f }
    val colorArgb get() = when (subColor) { "yellow" -> 0xFFFFE14D.toInt(); "cyan" -> 0xFF66FFFF.toInt(); "green" -> 0xFF77FF77.toInt(); else -> 0xFFFFFFFF.toInt() }

    companion object {
        fun fromJson(o: JSONObject?): VideoPrefs {
            val d = VideoPrefs()
            if (o == null) return d
            return VideoPrefs(
                o.optString("audioLang", d.audioLang), o.optString("subLang", d.subLang), o.optString("subSize", d.subSize),
                o.optString("subColor", d.subColor), o.optString("subBg", d.subBg),
                o.optBoolean("autoNext", d.autoNext), o.optBoolean("autoSkipIntro", d.autoSkipIntro),
                o.optBoolean("soloDialogos", d.soloDialogos),
                o.optBoolean("cinema", d.cinema), o.optInt("cinemaCount", d.cinemaCount).coerceIn(1, 3),
                o.optBoolean("dialogBoost", d.dialogBoost), o.optBoolean("clipsFeed", d.clipsFeed),
            )
        }
    }
}

/** Una pista de audio del video: «n» es lo que se le pide al servidor (?a=n). */
data class AudioTrack(val n: Int, val lang: String?, val label: String)

/** Miniaturas al adelantar: hojas de cols x rows fotos, una cada «interval» segundos. */
data class Trickplay(val interval: Double, val width: Int, val height: Int, val cols: Int, val rows: Int, val count: Int)
