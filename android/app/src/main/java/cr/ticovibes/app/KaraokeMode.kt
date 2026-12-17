package cr.ticovibes.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs

/**
 * Karaoke (como Apple Music Sing, igual que en el iPhone): con el micrófono prendido, si la canción ya tiene la voz
 * separada en el servidor, el reproductor de música toca la música sin voz y un segundo reproductor toca solo la voz,
 * pegada al mismo tiempo, con el volumen de la barrita. Si todavía no está separada, se pide y cambia sola al quedar lista.
 * Vive junto al reproductor del servicio (no en la pantalla), así sigue igual en celular, tablet y Fire TV.
 */
@OptIn(UnstableApi::class)
object KaraokeMode {
    /** El usuario prendió el micrófono. Queda prendido para las canciones que siguen. */
    var on by mutableStateOf(false); private set
    /** La canción que suena va con la voz aparte (la barrita funciona). */
    var singing by mutableStateOf(false); private set
    /** Volumen de la voz: 0 = sin voz, 1 = como en la canción. */
    var voiceLevel by mutableFloatStateOf(0.2f); private set
    /** null = todavía no se sabe; false = el servidor no tiene el karaoke instalado (no se muestra el micrófono). */
    var available by mutableStateOf<Boolean?>(null); private set
    val status = mutableStateMapOf<String, Api.KaraokeStatus>()

    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val follows = HashMap<String, Job>()
    /** La dirección original de cada canción que se cambió a la música sin voz, para volver. */
    private val original = HashMap<String, Uri>()
    private var app: Context? = null
    private var player: ExoPlayer? = null
    private var voice: ExoPlayer? = null
    private var http: DefaultHttpDataSource.Factory? = null
    private var voiceId: String? = null

    /** Lo llama MusicService al crear el reproductor de música. */
    fun attach(context: Context, p: ExoPlayer) {
        app = context.applicationContext
        player = p
        voiceLevel = prefs().getFloat("karaokeVoice", 0.2f)
        p.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) { if (!isPlaying) voice?.pause(); sync() }
            override fun onPositionDiscontinuity(old: Player.PositionInfo, new: Player.PositionInfo, reason: Int) {
                // Saltó (o empezó otra vuelta de Repetir): la voz va al mismo punto.
                voice?.let { if (singing) it.seekTo(p.currentPosition) }
            }
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) { main.post { applyToCurrent() } }
            override fun onPlayerError(error: PlaybackException) {
                // La música sin voz no se pudo tocar: se vuelve a la canción normal y se apaga el micrófono.
                if (isKaraoke(p.currentMediaItem)) { on = false; main.post { applyToCurrent() } }
            }
        })
    }

    private fun prefs() = app!!.getSharedPreferences("ticovibes", Context.MODE_PRIVATE)
    private fun api(): Api? = app?.let { Prefs(it).api() }
    private fun uriOf(m: MediaItem?) = m?.localConfiguration?.uri?.toString().orEmpty()
    private fun isKaraoke(m: MediaItem?) = "/karaoke/" in uriOf(m)
    private fun isRadio(m: MediaItem?) = "/radio/" in uriOf(m) || m?.mediaMetadata?.extras?.getBoolean("radio") == true || Listen.isListen(m)

    private fun online(): Boolean {
        val cm = app?.getSystemService(ConnectivityManager::class.java) ?: return true
        val caps = cm.getNetworkCapabilities(cm.activeNetwork ?: return false) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    fun isReady(id: String) = status[id]?.state == "ready"

    /** Prende o apaga el micrófono (desde la pantalla de la letra, en el celular o en la tele). */
    fun turn(value: Boolean) {
        if (value == on) return
        on = value
        val id = player?.currentMediaItem?.mediaId
        if (value && id != null && !isReady(id)) prepare(id)
        applyToCurrent()
    }

    fun setVoice(v: Float) {
        voiceLevel = v.coerceIn(0f, 1f)
        voice?.volume = voiceLevel
        app?.let { prefs().edit().putFloat("karaokeVoice", voiceLevel).apply() }
    }

    /** Pregunta cómo está la canción (sin pedir nada). Se llama al abrir la letra. */
    suspend fun check(api: Api, id: String) {
        val s = runCatching { api.karaokeStatus(id) }.getOrNull() ?: return
        status[id] = s
        available = s.available
        if (s.state == "queued" || s.state == "working") follow(id)
    }

    /** Pide al servidor que separe la voz y sigue el avance hasta que esté. */
    private fun prepare(id: String) {
        if (isReady(id) || follows[id]?.isActive == true) return
        val api = api() ?: return
        follows[id] = scope.launch {
            try {
                val s = api.karaokeRequest(id)
                status[id] = s; available = s.available
            } catch (_: Api.KaraokeMissing) {
                available = false
            } catch (_: Exception) { }
            follows.remove(id)
            follow(id)
        }
    }

    /** Mientras se separa, pregunta cada 3 s; al quedar lista, cambia sola a música + voz. */
    private fun follow(id: String) {
        val st = status[id]?.state
        if (st == "ready") { applyToCurrent(); return }
        if ((st != "queued" && st != "working") || follows[id]?.isActive == true) return
        val api = api() ?: return
        follows[id] = scope.launch {
            while (true) {
                delay(3000)
                if (!on || player?.currentMediaItem?.mediaId != id) break
                val s = runCatching { api.karaokeStatus(id) }.getOrNull() ?: continue
                status[id] = s
                if (s.state == "ready") { applyToCurrent(); break }
                if (s.state != "queued" && s.state != "working") break
            }
            follows.remove(id)
        }
    }

    /**
     * Deja la canción que suena como debe ir: música sin voz + voz (micrófono prendido y lista) o la canción normal.
     * Cambia en el mismo punto y sin perder la fila.
     */
    private fun applyToCurrent() {
        val p = player ?: return
        val idx = p.currentMediaItemIndex
        val item = p.currentMediaItem
        if (item == null || idx < 0 || isRadio(item)) { stopVoice(); return }
        val id = item.mediaId
        val want = on && isReady(id) && online()
        when {
            want && !isKaraoke(item) -> {
                original[id] = item.localConfiguration?.uri ?: return
                swap(p, idx, item, Uri.parse(api()?.karaokeUrl(id, "instrumental") ?: return))
                startVoice(id)
            }
            !want && isKaraoke(item) -> {
                stopVoice()
                val back = original.remove(id) ?: Uri.parse(api()?.let { "${it.baseUrl}/stream/$id" } ?: return)
                swap(p, idx, item, back)
            }
            want -> if (voiceId != id) startVoice(id)
            else -> {
                stopVoice()
                if (on && !isReady(id)) prepare(id)
            }
        }
    }

    private fun swap(p: ExoPlayer, idx: Int, item: MediaItem, uri: Uri) {
        val pos = p.currentPosition
        val play = p.playWhenReady
        p.replaceMediaItem(idx, item.buildUpon().setUri(uri).build())
        p.seekTo(idx, pos)
        p.prepare()
        p.playWhenReady = play
    }

    private fun voicePlayer(): ExoPlayer {
        voice?.let { return it }
        val ctx = app!!
        val f = DefaultHttpDataSource.Factory().setUserAgent("TicoVibes-Android").setAllowCrossProtocolRedirects(true)
        http = f
        // Sin manejar el foco de audio: el que manda es el reproductor de música (si no, se pausarían entre ellos).
        return ExoPlayer.Builder(ctx)
            .setMediaSourceFactory(DefaultMediaSourceFactory(DefaultDataSource.Factory(ctx, f)))
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), false)
            .build().also { voice = it }
    }

    private fun startVoice(id: String) {
        val api = api() ?: return
        val v = voicePlayer()
        http?.setDefaultRequestProperties(api.headers)
        v.setMediaItem(MediaItem.fromUri(api.karaokeUrl(id, "voz")))
        v.volume = voiceLevel
        v.playbackParameters = PlaybackParameters.DEFAULT
        v.prepare()
        voiceId = id
        singing = true
        main.removeCallbacks(tick)
        main.post(tick)
    }

    private fun stopVoice() {
        main.removeCallbacks(tick)
        voice?.let { it.pause(); it.clearMediaItems() }
        voiceId = null
        singing = false
    }

    fun release() {
        stopVoice()
        voice?.release(); voice = null
        player = null
        singing = false
    }

    private val tick: Runnable = object : Runnable {
        override fun run() {
            if (!singing) return
            sync()
            main.postDelayed(this, 250)
        }
    }

    /**
     * Mantiene la voz pegada a la música: si se corrió poco, la acelera o frena apenas (no se nota); si se corrió
     * mucho (o recién empieza), salta al mismo punto.
     */
    private fun sync() {
        val p = player ?: return
        val v = voice ?: return
        if (!singing) return
        if (!p.isPlaying) { if (v.playWhenReady) v.pause(); return }
        if (v.playbackState == Player.STATE_IDLE) v.prepare()
        if (!v.playWhenReady) { v.seekTo(p.currentPosition + 80); v.play(); return }
        if (!v.isPlaying) return // cargando: se revisa en el próximo
        val d = v.currentPosition - p.currentPosition
        val speed = when {
            abs(d) > 400 -> { v.seekTo(p.currentPosition + 80); 1f }
            abs(d) > 25 -> 1f - (if (d > 0) 1 else -1) * minOf(0.05f, abs(d) / 2000f + 0.01f)
            abs(d) < 12 -> 1f
            else -> v.playbackParameters.speed
        }
        if (v.playbackParameters.speed != speed) v.playbackParameters = PlaybackParameters(speed)
    }
}
