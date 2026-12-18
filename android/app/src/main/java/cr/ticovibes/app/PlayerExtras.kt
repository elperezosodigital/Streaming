package cr.ticovibes.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** Ajustes de sonido de este aparato (iguales al iPhone): crossfade, autoplay y ecualizador. */
object SoundPrefs {
    private fun sp(ctx: Context) = ctx.applicationContext.getSharedPreferences("sonido", Context.MODE_PRIVATE)

    /** Segundos de crossfade (0 = canciones seguidas, sin pausa). */
    fun crossfade(ctx: Context): Int = sp(ctx).getInt("crossfade", 0).coerceIn(0, 12)
    fun setCrossfade(ctx: Context, s: Int) = sp(ctx).edit().putInt("crossfade", s.coerceIn(0, 12)).apply()

    /** Al acabarse la fila, seguir con música parecida. */
    fun autoplay(ctx: Context): Boolean = sp(ctx).getBoolean("autoplay", true)
    fun setAutoplay(ctx: Context, on: Boolean) = sp(ctx).edit().putBoolean("autoplay", on).apply()

    /** Volumen parejo (EBU R128): "apagado", "cancion" (cada una por su lado) o "album" (todo el disco igual). */
    fun levelMode(ctx: Context): String = sp(ctx).getString("levelMode", "cancion").takeIf { it == "apagado" || it == "album" } ?: "cancion"
    fun setLevelMode(ctx: Context, m: String) {
        sp(ctx).edit().putString("levelMode", m).apply()
        Loudness.apply(ctx)
    }

    /** Ganancias del ecualizador (dB, -12 a 12) en las 10 bandas de [Eq.BANDS]. */
    fun eq(ctx: Context): List<Int> {
        val g = sp(ctx).getString("eq", "").orEmpty().split(',').mapNotNull { it.trim().toIntOrNull() }
        return if (g.size == Eq.BANDS.size) g else List(Eq.BANDS.size) { 0 }
    }
    fun setEq(ctx: Context, g: List<Int>) {
        sp(ctx).edit().putString("eq", g.joinToString(",")).apply()
        Eq.apply(ctx)
    }
}

/**
 * Ecualizador de 10 bandas (como el de Spotify). Android trae su propio ecualizador por aparato
 * (casi siempre de 5 bandas): cada banda del aparato toma lo que diga la curva de 10 en su frecuencia.
 */
object Eq {
    val BANDS = listOf(32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000)
    val PRESETS: List<Pair<String, List<Int>>> = listOf(
        "Plano" to listOf(0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
        "Más graves" to listOf(6, 5, 4, 2, 0, 0, 0, 0, 0, 0),
        "Menos graves" to listOf(-6, -5, -4, -2, 0, 0, 0, 0, 0, 0),
        "Más agudos" to listOf(0, 0, 0, 0, 0, 1, 2, 4, 5, 6),
        "Voces" to listOf(-2, -2, -1, 1, 3, 4, 3, 1, 0, -1),
        "Acústico" to listOf(4, 3, 2, 1, 1, 1, 2, 3, 3, 2),
        "Clásica" to listOf(4, 3, 2, 1, -1, -1, 0, 2, 3, 4),
        "Dance" to listOf(5, 6, 4, 0, 1, 2, 4, 4, 3, 0),
        "Electrónica" to listOf(4, 4, 1, 0, -2, 2, 1, 1, 4, 5),
        "Hip-hop" to listOf(5, 4, 1, 3, -1, -1, 1, -1, 2, 3),
        "Jazz" to listOf(4, 3, 1, 2, -2, -2, 0, 1, 3, 4),
        "Latino" to listOf(4, 3, 0, 0, -1, -1, -1, 0, 3, 4),
        "Pop" to listOf(-1, -1, 0, 2, 4, 4, 2, 0, -1, -2),
        "Rock" to listOf(5, 4, 3, 1, -1, -1, 1, 3, 4, 5),
        "Noche (volumen bajo)" to listOf(5, 4, 3, 1, 0, 0, 1, 2, 3, 4),
    )

    private val effects = mutableMapOf<Int, android.media.audiofx.Equalizer>()
    @Volatile private var sessions = setOf<Int>()

    /** El reproductor cambió de sesión de audio: el ecualizador se engancha a la nueva. */
    @Synchronized fun attach(ctx: Context, sessionId: Int) {
        if (sessionId == C.AUDIO_SESSION_ID_UNSET || sessionId == 0) return
        sessions = sessions + sessionId
        apply(ctx)
    }

    @Synchronized fun detach(sessionId: Int) {
        sessions = sessions - sessionId
        effects.remove(sessionId)?.let { runCatching { it.release() } }
    }

    /** Pone las ganancias guardadas en cada sesión (si está plano, se apaga y la música va tal cual). */
    @Synchronized fun apply(ctx: Context) {
        val gains = SoundPrefs.eq(ctx)
        val flat = gains.all { it == 0 }
        for (id in sessions) {
            val eq = effects[id] ?: if (flat) continue else runCatching { android.media.audiofx.Equalizer(0, id) }.getOrNull()?.also { effects[id] = it } ?: continue
            runCatching {
                val range = eq.bandLevelRange // milibeles
                for (b in 0 until eq.numberOfBands) {
                    val hz = eq.getCenterFreq(b.toShort()) / 1000.0
                    val db = curveAt(gains, hz)
                    eq.setBandLevel(b.toShort(), (db * 100).toInt().coerceIn(range[0].toInt(), range[1].toInt()).toShort())
                }
                eq.enabled = !flat
            }
        }
    }

    /** La curva de 10 bandas en cualquier frecuencia (interpolada en escala logarítmica). */
    private fun curveAt(g: List<Int>, hz: Double): Double {
        if (hz <= BANDS.first()) return g.first().toDouble()
        if (hz >= BANDS.last()) return g.last().toDouble()
        val i = BANDS.indexOfLast { it <= hz }
        val a = Math.log(BANDS[i].toDouble()); val b = Math.log(BANDS[i + 1].toDouble())
        val t = (Math.log(hz) - a) / (b - a)
        return g[i] + (g[i + 1] - g[i]) * t
    }
}

/**
 * Volumen parejo (como «Normalizar volumen» de Spotify): el servidor midió cada canción (src/audio.js) y aquí
 * solo se baja el volumen de las más fuertes, nunca se sube. Igual que el iPhone y la web.
 */
object Loudness {
    /** Cuánto bajar la canción [mediaId] (1 = tal cual). */
    fun factor(ctx: Context, mediaId: String?): Float {
        if (mediaId == null) return 1f
        val mode = SoundPrefs.levelMode(ctx)
        if (mode == "apagado") return 1f
        val item = RemoteControl.library?.byId(mediaId) ?: return 1f
        if (!item.isAudio) return 1f
        val db = (if (mode == "album") item.albumGainDb ?: item.gainDb else item.gainDb) ?: return 1f
        return Math.pow(10.0, db / 20).toFloat().coerceIn(0.05f, 1f)
    }

    /** Cambió el modo en Sonido: la que suena lo toma ya (si no se está fundiendo con otra). */
    fun apply(ctx: Context) {
        val p = MusicService.instance ?: return
        if (!Crossfade.fading) p.volume = factor(ctx, p.currentMediaItem?.mediaId)
    }
}

/** Temporizador para dormir: baja la música poco a poco y la pausa (o la detiene al terminar la canción). */
object SleepTimer {
    private val main = Handler(Looper.getMainLooper())
    /** Cuándo se detiene (milisegundos del reloj) o null. Lo lee la pantalla "Reproduciendo". */
    var endsAt by mutableStateOf<Long?>(null)
        private set
    var endOfSong by mutableStateOf(false)
        private set
    private val fire = Runnable { fadeOut() }

    fun set(minutes: Int) {
        cancel()
        if (minutes <= 0) return
        endsAt = System.currentTimeMillis() + minutes * 60_000L
        main.postDelayed(fire, minutes * 60_000L)
    }

    /** Detener en [ms] milisegundos (al terminar el capítulo de un audiolibro). */
    fun setMillis(ms: Long) {
        cancel()
        if (ms <= 0) { fadeOut(); return }
        endsAt = System.currentTimeMillis() + ms
        main.postDelayed(fire, ms)
    }

    fun atEndOfSong() {
        cancel()
        endOfSong = true
        Crossfade.cancel()
        MusicService.instance?.pauseAtEndOfMediaItems = true
    }

    fun cancel() {
        main.removeCallbacks(fire)
        endsAt = null
        endOfSong = false
        MusicService.instance?.pauseAtEndOfMediaItems = false
    }

    /** La canción terminó con "Al terminar la canción": queda en pausa. */
    internal fun songEnded() {
        endOfSong = false
        MusicService.instance?.pauseAtEndOfMediaItems = false
    }

    // 10 s bajando el volumen, como Apple Music.
    private fun fadeOut() {
        endsAt = null
        val p = MusicService.instance ?: return
        val base = p.volume.takeIf { it > 0f } ?: 1f // con volumen parejo, la canción ya va más baja
        var step = 0
        val tick = object : Runnable {
            override fun run() {
                step++
                p.volume = (base * (1f - step / 20f)).coerceAtLeast(0f)
                if (step < 20 && p.isPlaying) main.postDelayed(this, 500) else { p.pause(); p.volume = base }
            }
        }
        main.post(tick)
    }
}

/**
 * Crossfade (como Spotify): en los últimos segundos, la canción que termina pasa a un reproductor aparte
 * que baja el volumen, mientras la siguiente ya suena en el principal y sube. Sin crossfade, ExoPlayer
 * ya toca las canciones seguidas sin pausa (carga la siguiente antes de que termine la actual).
 */
@OptIn(UnstableApi::class)
object Crossfade {
    private val main = Handler(Looper.getMainLooper())
    private var tail: ExoPlayer? = null
    private var tailFor: String? = null
    var fading = false
        private set
    private var app: Context? = null
    private var p: ExoPlayer? = null

    private val poll = object : Runnable {
        override fun run() { check(); main.postDelayed(this, 100) }
    }

    fun attach(ctx: Context, player: ExoPlayer) {
        app = ctx.applicationContext
        p = player
        main.removeCallbacks(poll)
        main.post(poll)
    }

    private fun isRadio(m: androidx.media3.common.MediaItem?) = m?.mediaMetadata?.extras?.getBoolean("radio") == true || Listen.isListen(m) ||
        "/radio/" in (m?.localConfiguration?.uri?.toString() ?: "")

    private fun check() {
        val p = p ?: return
        val ctx = app ?: return
        if (fading || !p.isPlaying) return
        val secs = SoundPrefs.crossfade(ctx)
        val item = p.currentMediaItem
        val uri = item?.localConfiguration?.uri?.toString().orEmpty()
        if (secs <= 0 || item == null || isRadio(item) || "/karaoke/" in uri || KaraokeMode.on || SleepTimer.endOfSong ||
            p.repeatMode == Player.REPEAT_MODE_ONE || !p.hasNextMediaItem()) { dropTail(); return }
        val dur = p.duration.takeIf { it != C.TIME_UNSET && it > secs * 2000L } ?: return
        val left = dur - p.currentPosition
        val key = "${item.mediaId}@${p.currentMediaItemIndex}"
        // 10 s antes se prepara el final de esta canción en el reproductor aparte (en pausa, ya cargado).
        if (left <= secs * 1000L + 10_000 && tailFor != key) {
            dropTail()
            tail = MusicService.newTailPlayer(ctx).also { t ->
                t.setMediaItem(item, dur - secs * 1000L)
                t.volume = 0f
                t.prepare()
            }
            tailFor = key
        }
        val t = tail ?: return
        if (left <= secs * 1000L && tailFor == key && t.playbackState == Player.STATE_READY) start(p, t, left)
    }

    private fun start(p: ExoPlayer, t: ExoPlayer, leftMs: Long) {
        fading = true
        // Cada una con su volumen parejo: la que se apaga sigue con el suyo y la que entra sube hasta el de ella.
        val oldBase = p.volume.takeIf { it > 0f } ?: 1f
        // El final ya está cargado desde donde empieza el crossfade (se repiten como mucho 0,1 s).
        t.volume = oldBase
        t.play()
        p.volume = 0f
        p.seekToNextMediaItem()
        p.play()
        val base = app?.let { Loudness.factor(it, p.currentMediaItem?.mediaId) } ?: 1f
        val t0 = System.currentTimeMillis()
        val total = leftMs.coerceAtLeast(500)
        val ramp = object : Runnable {
            override fun run() {
                val x = ((System.currentTimeMillis() - t0).toFloat() / total).coerceIn(0f, 1f)
                p.volume = base * sin(x * PI / 2).toFloat()
                t.volume = oldBase * cos(x * PI / 2).toFloat()
                if (x < 1f && fading) main.postDelayed(this, 50) else finish(base)
            }
        }
        main.post(ramp)
    }

    private fun finish(base: Float) {
        fading = false
        p?.volume = base
        dropTail()
    }

    private fun dropTail() {
        tail?.let { runCatching { Eq.detach(it.audioSessionId); it.release() } }
        tail = null
        tailFor = null
    }

    /** Pausa, otra canción o fila nueva a mitad del crossfade: se corta y queda solo la principal. */
    fun cancel() {
        if (fading) { fading = false; p?.let { pl -> pl.volume = app?.let { Loudness.factor(it, pl.currentMediaItem?.mediaId) } ?: 1f } }
        dropTail()
    }
}

/**
 * Autoplay (como Apple Music y Spotify): cuando suena la última canción de la fila, el servidor elige
 * canciones parecidas y se agregan al final, así la música sigue sin cortarse.
 */
@OptIn(UnstableApi::class)
class Autoplay(private val app: Context, private val p: ExoPlayer) : Player.Listener {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val recent = ArrayDeque<String>()
    private var askedFor: String? = null

    companion object {
        /** Desde qué canción de la fila empieza lo del autoplay (para "A continuación"). */
        var startId by mutableStateOf<String?>(null)
    }

    private fun isRadio(m: androidx.media3.common.MediaItem?) = m?.mediaMetadata?.extras?.getBoolean("radio") == true || Listen.isListen(m) ||
        "/radio/" in (m?.localConfiguration?.uri?.toString() ?: "")

    override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
        if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED) startId = null // fila nueva
        if (mediaItem == null || isRadio(mediaItem)) return
        recent.remove(mediaItem.mediaId)
        recent.addFirst(mediaItem.mediaId)
        while (recent.size > 5) recent.removeLast()
        maybeFetch()
    }

    override fun onPlaybackStateChanged(state: Int) {
        // La fila se acabó sin que llegaran (p. ej. sin red un momento): se intenta otra vez y sigue.
        if (state == Player.STATE_ENDED) maybeFetch(playNow = true)
    }

    override fun onRepeatModeChanged(repeatMode: Int) { maybeFetch() }

    private fun maybeFetch(playNow: Boolean = false) {
        val cur = p.currentMediaItem ?: return
        if (isRadio(cur) || !SoundPrefs.autoplay(app) || MusicService.endlessPool != null || Jam.isGuest) return
        if (p.repeatMode != Player.REPEAT_MODE_OFF || p.hasNextMediaItem()) return
        if (!playNow && askedFor == cur.mediaId) return
        askedFor = cur.mediaId
        val lib = RemoteControl.library ?: return
        val seeds = recent.toList().ifEmpty { listOf(cur.mediaId) }
        val exclude = (0 until p.mediaItemCount).map { p.getMediaItemAt(it).mediaId }.takeLast(300)
        scope.launch {
            val ids = runCatching { withContext(Dispatchers.IO) { Prefs(app).api().autoplay(seeds, exclude) } }.getOrNull().orEmpty()
            val songs = ids.mapNotNull { lib.byId(it) }.filter { it.isAudio }
            if (songs.isEmpty() || p.currentMediaItem?.mediaId != cur.mediaId) return@launch
            startId = songs.first().id
            p.addMediaItems(songs.map { PlayerActivity.musicItem(app, it) })
            if (p.shuffleModeEnabled) p.shuffleModeEnabled = false
            // Lo ya sonado de atrás se quita (máximo 50), para que la fila no crezca sin límite.
            val drop = p.currentMediaItemIndex - 50
            if (drop > 0) p.removeMediaItems(0, drop)
            if (playNow || p.playbackState == Player.STATE_ENDED) { p.seekToNextMediaItem(); p.prepare(); p.play() }
        }
    }
}

/** Lo demás que escucha el reproductor: el ecualizador en su sesión de audio y el final de "Al terminar la canción". */
@OptIn(UnstableApi::class)
class SoundListener(private val app: Context, private val p: ExoPlayer) : Player.Listener {
    init { Eq.attach(app, p.audioSessionId) }
    override fun onAudioSessionIdChanged(audioSessionId: Int) { Eq.attach(app, audioSessionId) }
    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) SleepTimer.songEnded()
        if (!playWhenReady) Crossfade.cancel()
    }
    override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
        // Se eligió otra canción a mano (no la siguiente del crossfade): se corta el que se apagaba.
        if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED) Crossfade.cancel()
        // Volumen parejo: cada canción con lo suyo (en el crossfade lo pone la rampa).
        if (!Crossfade.fading) p.volume = Loudness.factor(app, mediaItem?.mediaId)
    }
}
