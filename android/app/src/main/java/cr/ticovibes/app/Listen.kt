package cr.ticovibes.app

import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.AudioBook
import cr.ticovibes.app.data.ListenProgress
import cr.ticovibes.app.data.PodcastEpisode
import cr.ticovibes.app.data.PodcastFeed
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Podcasts y audiolibros: suenan en el reproductor de música (extra "listen" = clave del progreso), a la
 * velocidad de cada usuario, y el servidor guarda dónde quedó cada episodio o libro. Igual que el iPhone
 * (Core/Listen.swift) y la web. Ids: «ep:<podcast>:<episodio>» y «bk:<libro>:<capítulo>».
 */
object Listen {
    val speeds = listOf(0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f)
    var speed by mutableStateOf(1f)
    val progress = mutableStateMapOf<String, ListenProgress>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var lastSave = 0L
    /** Capítulos adentro de cada archivo de audiolibro (id del reproductor → capítulos), para «al terminar el capítulo». */
    private val chapters = mutableMapOf<String, List<cr.ticovibes.app.data.BookChapter>>()

    /** Dónde termina (segundos) el capítulo que suena, en libros de un solo archivo con capítulos adentro. null = no hay. */
    fun chapterEnd(m: MediaItem?, positionSec: Double, durationSec: Double): Double? {
        val chs = m?.mediaId?.let { chapters[it] }?.takeIf { it.size > 1 } ?: return null
        chs.firstOrNull { it.start > positionSec + 1 }?.let { return it.start }
        return durationSec.takeIf { it > 0 }
    }

    /** «Al terminar el capítulo»: con capítulos adentro, para al final del que suena; si no, al terminar el archivo. */
    fun sleepAtChapterEnd() {
        val p = MusicService.instance ?: return
        val dur = p.duration.takeIf { it > 0 }?.div(1000.0) ?: 0.0
        val end = chapterEnd(p.currentMediaItem, p.currentPosition / 1000.0, dur)
        if (end == null) { SleepTimer.atEndOfSong(); return }
        val rate = p.playbackParameters.speed.takeIf { it > 0f } ?: 1f
        // 10 s antes, para que la música baje poco a poco y quede justo al final del capítulo.
        SleepTimer.setMillis((((end - p.currentPosition / 1000.0) / rate) * 1000 - 10_000).toLong().coerceAtLeast(0))
    }

    suspend fun load(api: Api) {
        runCatching { api.listenState() }.onSuccess { (p, s) -> progress.clear(); progress.putAll(p); speed = s }
    }

    fun setSpeed(ctx: Context, v: Float) {
        speed = v
        MusicService.instance?.let { p -> if (isListen(p.currentMediaItem)) p.setPlaybackSpeed(v) }
        val api = Prefs(ctx.applicationContext).api()
        scope.launch { runCatching { api.saveListen(JSONObject().put("speed", v.toDouble())) } }
    }

    fun isListen(m: MediaItem?): Boolean = m?.mediaMetadata?.extras?.getString("listen") != null
    private fun track(m: MediaItem): Int? = m.mediaId.split(":").takeIf { it.size == 3 && it[0] == "bk" }?.get(2)?.toIntOrNull()

    /** Desde dónde seguir (ms): el episodio donde quedó; en un libro, solo el capítulo donde quedó. */
    fun resumeMs(m: MediaItem): Long {
        val key = m.mediaMetadata.extras?.getString("listen") ?: return 0
        val p = progress[key] ?: return 0
        if (p.done) return 0
        track(m)?.let { if (it != p.track) return 0 }
        return if (p.pos > 5) (p.pos * 1000).toLong() else 0
    }

    fun save(ctx: Context, p: Player, done: Boolean = false) {
        val m = p.currentMediaItem ?: return
        val key = m.mediaMetadata.extras?.getString("listen") ?: return
        lastSave = System.currentTimeMillis()
        val dur = p.duration.takeIf { it > 0 }?.div(1000.0) ?: 0.0
        val pos = if (done) dur else p.currentPosition / 1000.0
        val t = track(m)
        progress[key] = ListenProgress(pos, dur, done || (dur > 60 && pos >= dur - 30), t)
        val body = JSONObject().put("key", key).put("pos", pos).put("dur", dur).put("done", done)
        if (t != null) body.put("track", t)
        val api = Prefs(ctx.applicationContext).api()
        scope.launch { runCatching { api.saveListen(body) } }
    }

    /** Lo engancha MusicService: velocidad, seguir donde quedó y guardar el avance. */
    fun attach(ctx: Context, p: ExoPlayer) {
        val app = ctx.applicationContext
        val main = Handler(Looper.getMainLooper())
        p.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                val listen = isListen(mediaItem)
                p.setPlaybackSpeed(if (listen) speed else 1f)
                if (listen && mediaItem != null && p.currentPosition < 2000) {
                    val at = resumeMs(mediaItem)
                    if (at > 0) p.seekTo(at)
                }
            }
            override fun onIsPlayingChanged(isPlaying: Boolean) { if (!isPlaying && isListen(p.currentMediaItem)) save(app, p) }
            override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_ENDED && isListen(p.currentMediaItem)) save(app, p, done = true) }
            override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
                // Pasó al siguiente capítulo o episodio: el anterior quedó terminado.
                if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION) {
                    val old = oldPosition.mediaItem
                    val key = old?.mediaMetadata?.extras?.getString("listen") ?: return
                    if (key.startsWith("e:")) {
                        progress[key] = ListenProgress(oldPosition.positionMs / 1000.0, oldPosition.positionMs / 1000.0, true, null)
                        val api = Prefs(app).api()
                        scope.launch { runCatching { api.saveListen(JSONObject().put("key", key).put("pos", oldPosition.positionMs / 1000.0).put("dur", oldPosition.positionMs / 1000.0).put("done", true)) } }
                    }
                }
            }
        })
        val poll = object : Runnable {
            override fun run() {
                if (p.isPlaying && isListen(p.currentMediaItem) && System.currentTimeMillis() - lastSave > 15_000) save(app, p)
                main.postDelayed(this, 5_000)
            }
        }
        main.post(poll)
    }

    // ---------- Elementos para el reproductor ----------
    private fun item(api: Api, id: String, key: String, path: String, title: String, artist: String?, album: String, art: String?): MediaItem =
        MediaItem.Builder()
            .setMediaId(id)
            .setUri(Uri.parse(api.baseUrl + path))
            .setMediaMetadata(
                MediaMetadata.Builder().setTitle(title).setArtist(artist ?: album).setAlbumTitle(album)
                    .setIsBrowsable(false).setIsPlayable(true)
                    .setExtras(Bundle().apply { putString("listen", key) })
                    .apply { art?.let { setArtworkUri(Uri.parse(if (it.startsWith("http")) it else api.withToken(api.baseUrl + it))) } }
                    .build(),
            )
            .build()

    fun episodeItem(api: Api, f: PodcastFeed, e: PodcastEpisode): MediaItem =
        item(api, "ep:${f.id}:${e.id}", "e:${f.id}:${e.id}", "/podcast/${f.id}/${e.id}", e.title, f.author, f.title, e.image ?: f.image)

    fun bookItems(api: Api, b: AudioBook): List<MediaItem> = b.tracks.map { t ->
        t.chapters?.takeIf { it.size > 1 }?.let { chapters["bk:${b.id}:${t.n}"] = it }
        item(api, "bk:${b.id}:${t.n}", "b:${b.id}", "/audiolibro/${b.id}/${t.n}", t.title, b.author, b.title,
            if (b.cover) "/api/audiolibros/${b.id}/portada" else null)
    }

    /** Pone la fila en el reproductor de música y abre "Reproduciendo". */
    fun play(ctx: Context, items: List<MediaItem>, index: Int, startMs: Long? = null) {
        if (items.isEmpty()) return
        val p = MusicService.player(ctx)
        MusicService.refreshAuth(ctx)
        MusicService.endlessPool = null
        p.shuffleModeEnabled = false
        p.repeatMode = Player.REPEAT_MODE_OFF
        p.setPlaybackSpeed(speed)
        p.setMediaItems(items, index, startMs ?: resumeMs(items[index])) // startMs: desde un marcador
        Widgets.recordPlayer(ctx, items, index) // widget «Seguir escuchando»
        p.prepare()
        p.play()
        MusicService.connect(ctx)
        ctx.startActivity(PlayerActivity.attachIntent(ctx))
    }
}
