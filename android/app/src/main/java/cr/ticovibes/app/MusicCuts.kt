package cr.ticovibes.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import cr.ticovibes.app.data.Route
import java.io.IOException

/**
 * Anota en el «Registro de fallas» cada vez que la música se corta: cuánto duró, por dónde venía (Wi-Fi o datos,
 * casa o internet) y por qué. Si el corte no fue por datos sino del propio teléfono, también lo dice.
 */
@OptIn(UnstableApi::class)
object MusicCuts {
    @Volatile private var lastError = 0L
    @Volatile private var lastErrorText = ""
    private var cutAt = 0L
    private var cutPos = 0L
    private var wasReady = false
    private var underruns = 0
    private var underrunLogged = 0L

    /** Lo llama MusicLoadErrors (hilo de carga) en cada intento fallido. */
    fun loadFailed(e: IOException) {
        lastErrorText = MusicNet.statusOf(e)?.let { "el servidor contestó $it" } ?: generateSequence(e as Throwable) { it.cause }.last().javaClass.simpleName
        lastError = SystemClock.elapsedRealtime()
    }

    /** Hubo un intento fallido hace muy poco: no es que la red esté lenta, es que no llega. */
    fun failingNow() = lastError > 0 && SystemClock.elapsedRealtime() - lastError < 15_000

    private fun where(app: Context): String {
        val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val caps = if (Build.VERSION.SDK_INT < 23) null else runCatching { cm?.getNetworkCapabilities(cm.activeNetwork) }.getOrNull()
        val net = when {
            caps == null -> "sin red"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "datos móviles"
            else -> "otra red"
        }
        val vpn = if (caps?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true) " con VPN" else ""
        return "$net$vpn, ${if (Route.away) "por internet" else "directo al servidor"}"
    }

    private fun clock(ms: Long) = "%d:%02d".format(ms / 60_000, ms / 1000 % 60)

    fun attach(ctx: Context, p: ExoPlayer) {
        val app = ctx.applicationContext
        fun song() = p.currentMediaItem?.let { "«${it.mediaMetadata.title ?: it.mediaId}»" } ?: "?"
        fun fromServer() = MusicNet.patient(p.currentMediaItem?.localConfiguration?.uri?.toString().orEmpty())
        p.addListener(object : Player.Listener {
            override fun onPositionDiscontinuity(old: Player.PositionInfo, new: Player.PositionInfo, reason: Int) {
                // Adelantar o cambiar de canción también carga un momento: eso no es un corte.
                wasReady = false; cutAt = 0L
            }
            override fun onPlaybackStateChanged(state: Int) {
                when (state) {
                    Player.STATE_BUFFERING -> if (wasReady && p.playWhenReady && fromServer()) {
                        cutAt = SystemClock.elapsedRealtime(); cutPos = p.currentPosition
                        Diag.log("música", "se cortó ${song()} en ${clock(cutPos)} (${where(app)})")
                    }
                    Player.STATE_READY -> {
                        if (cutAt > 0) {
                            val why = if (lastError >= cutAt - MusicNet.BUFFER_MS && lastErrorText.isNotEmpty()) "falló la conexión: $lastErrorText" else "los datos llegaban muy lento"
                            Diag.log("música", "siguió ${song()} en ${clock(cutPos)} después de ${(SystemClock.elapsedRealtime() - cutAt) / 1000} s ($why)")
                            cutAt = 0L
                        }
                        wasReady = true
                    }
                    else -> { wasReady = false; cutAt = 0L }
                }
            }
            override fun onPlayerError(error: PlaybackException) {
                Diag.log("música", "no se pudo seguir con ${song()} en ${clock(p.currentPosition)} (${where(app)}): ${error.errorCodeName} ${MusicNet.statusOf(error) ?: ""}".trim())
            }
        })
        p.addAnalyticsListener(object : AnalyticsListener {
            /** El teléfono no alcanzó a darle sonido al parlante aunque la canción ya estaba bajada. */
            override fun onAudioUnderrun(t: AnalyticsListener.EventTime, bufferSize: Int, bufferSizeMs: Long, elapsedSinceLastFeedMs: Long) {
                if (p.playbackState != Player.STATE_READY) return // ya se anota como corte de datos
                underruns++
                val now = SystemClock.elapsedRealtime()
                if (underrunLogged > 0 && now - underrunLogged < 60_000) return
                Diag.log("música", "brinco del sonido en ${song()} con la canción ya bajada ($underruns desde el último aviso, salida ${EqOutputs.current}): es del teléfono, no de la red")
                underrunLogged = now; underruns = 0
            }
        })
    }
}
