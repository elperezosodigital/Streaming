package cr.ticovibes.app

import android.content.Context
import android.media.MediaCodecList
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioCapabilities

/**
 * ¿Puede este aparato tocar el audio original (Dolby Atmos E-AC-3 JOC, TrueHD, AC-3, DTS)?
 * Sí si lo manda sin tocar a la barra de sonido/TV (passthrough) o si tiene decodificador.
 * Si no, se pide al servidor la versión AAC estéreo (?stereo=1).
 */
@OptIn(UnstableApi::class)
object AudioSupport {
    private data class Codec(val mimes: List<String>, val encodings: List<Int>)

    private val CODECS = mapOf(
        "eac3" to Codec(listOf("audio/eac3-joc", "audio/eac3"), listOf(C.ENCODING_E_AC3_JOC, C.ENCODING_E_AC3)),
        "truehd" to Codec(listOf("audio/true-hd"), listOf(C.ENCODING_DOLBY_TRUEHD)),
        "ac3" to Codec(listOf("audio/ac3"), listOf(C.ENCODING_AC3)),
        "dts" to Codec(listOf("audio/vnd.dts", "audio/vnd.dts.hd"), listOf(C.ENCODING_DTS, C.ENCODING_DTS_HD)),
    )

    private val decoders: Set<String> by lazy {
        runCatching {
            MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
                .filter { !it.isEncoder }
                .flatMap { it.supportedTypes.map(String::lowercase) }
                .toSet()
        }.getOrDefault(emptySet())
    }

    /** null o códec común (aac, mp3, flac…) = sí; ExoPlayer los decodifica siempre. */
    @Suppress("DEPRECATION")
    fun canPlay(context: Context, codec: String?): Boolean {
        val c = CODECS[codec?.lowercase() ?: return true] ?: return true
        val caps = AudioCapabilities.getCapabilities(context)
        if (c.encodings.any { caps.supportsEncoding(it) }) return true
        return c.mimes.any { it in decoders }
    }

    /** Si el aparato manda Atmos tal cual a la barra de sonido o TV. */
    @Suppress("DEPRECATION")
    fun atmosPassthrough(context: Context): Boolean {
        val caps = AudioCapabilities.getCapabilities(context)
        return caps.supportsEncoding(C.ENCODING_E_AC3_JOC) || caps.supportsEncoding(C.ENCODING_DOLBY_TRUEHD)
    }
}
