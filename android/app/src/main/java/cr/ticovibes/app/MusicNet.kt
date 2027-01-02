package cr.ticovibes.app

import android.app.ActivityManager
import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import java.io.IOException

/** Qué hacer cuando una canción del servidor no baja. Sin nada de Android, para poder probarlo (MusicNetTest). */
object MusicNet {
    enum class Kind {
        /** Corte de red, o el servidor se está reiniciando: se espera y se sigue en el mismo segundo. */
        NETWORK,
        /** La sesión ya no vale: insistir no sirve. */
        DENIED,
        /** El servidor contestó que esa canción no se puede dar (no está, no se pudo convertir). */
        BROKEN,
    }

    /** status: lo que contestó el servidor, o null si no contestó. */
    fun kind(status: Int?): Kind = when (status) {
        null, 408, 429, 502, 503, 504, in 520..530 -> Kind.NETWORK // 520 a 530: Cloudflare no alcanza el servidor
        401, 403 -> Kind.DENIED
        else -> Kind.BROKEN
    }

    /** Intentos seguidos sin recibir nada antes de rendirse: uno cada 5 s, unos 10 minutos. */
    const val MAX_TRIES = 120

    /** Solo las canciones se esperan con paciencia: la radio, los podcasts y el karaoke tienen su propio plan. */
    fun patient(uri: String) = "/stream/" in uri

    /** Espera antes del intento que sigue a la falla número `count`; null = rendirse. */
    fun delayMs(count: Int, status: Int?): Long? =
        if (kind(status) != Kind.NETWORK || count > MAX_TRIES) null else (count * 1000L).coerceAtMost(5000L)

    /** Memoria para la música adelantada: 48 MB (3 minutos de FLAC de CD ocupan unos 22), menos en aparatos chicos. */
    fun bufferBytes(memoryClassMb: Int): Int = (memoryClassMb / 5).coerceIn(13, 48) * 1024 * 1024

    const val BUFFER_MS = 180_000

    fun statusOf(e: Throwable?): Int? = generateSequence(e) { it.cause }.take(8)
        .filterIsInstance<HttpDataSource.InvalidResponseCodeException>().firstOrNull()?.responseCode
}

/** Baja 3 minutos por adelantado (como el iPhone): un corte corto del Wi-Fi no llega a oírse. */
@OptIn(UnstableApi::class)
fun musicLoadControl(ctx: Context): DefaultLoadControl {
    val mb = (ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)?.memoryClass ?: 128
    return DefaultLoadControl.Builder()
        .setBufferDurationsMs(MusicNet.BUFFER_MS, MusicNet.BUFFER_MS,
            DefaultLoadControl.DEFAULT_BUFFER_FOR_PLAYBACK_MS, DefaultLoadControl.DEFAULT_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS)
        .setTargetBufferBytes(MusicNet.bufferBytes(mb))
        .build()
}

/**
 * Cuando la canción deja de bajar se sigue intentando hasta que la red vuelva, sin soltar el reproductor: así queda
 * «cargando» (con el Wi-Fi y el servicio despiertos aunque el teléfono esté bloqueado) y continúa sola donde iba.
 */
@OptIn(UnstableApi::class)
class MusicLoadErrors(private val onError: (IOException) -> Unit) : DefaultLoadErrorHandlingPolicy() {
    /** Las canciones no fallan por cantidad de intentos: lo decide getRetryDelayMsFor. */
    override fun getMinimumLoadableRetryCount(dataType: Int): Int = Int.MAX_VALUE

    override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
        val base = super.getRetryDelayMsFor(info)
        if (!MusicNet.patient(info.loadEventInfo.dataSpec.uri.toString())) {
            return if (info.errorCount > DEFAULT_MIN_LOADABLE_RETRY_COUNT) C.TIME_UNSET else base
        }
        onError(info.exception)
        if (base == C.TIME_UNSET) return base // archivo dañado: no es la red
        return MusicNet.delayMs(info.errorCount, MusicNet.statusOf(info.exception)) ?: C.TIME_UNSET
    }
}
