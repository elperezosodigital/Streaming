package cr.ticovibes.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.ui.PlayerView
import cr.ticovibes.app.data.Prefs
import org.json.JSONArray
import org.json.JSONObject
import cr.ticovibes.app.data.MediaItem as Item

/**
 * Reproductor a pantalla completa con ExoPlayer (Media3).
 * - Lee MP4/MKV/WebM directo del servidor con Range (adelantar/retroceder sin esperar).
 * - Recuerda dónde quedaste y sigue con el próximo episodio o canción.
 * - Control remoto: OK muestra controles, ◀ ▶ saltan 10 s, botones multimedia funcionan.
 * - MediaSession: Fire TV / Alexa pueden pausar y reanudar.
 */
@OptIn(UnstableApi::class)
class PlayerActivity : ComponentActivity() {

    private lateinit var prefs: Prefs
    private lateinit var player: ExoPlayer
    private lateinit var view: PlayerView
    private var session: MediaSession? = null
    private lateinit var queue: List<QueueEntry>
    private val handler = Handler(Looper.getMainLooper())
    private val fellBack = mutableSetOf<String>()

    /** Lo mínimo de cada archivo que el reproductor necesita. */
    data class QueueEntry(val id: String, val title: String, val subtitle: String, val needsTranscode: Boolean, val audio: Boolean)

    private val saver = object : Runnable {
        override fun run() { savePosition(); handler.postDelayed(this, 10_000) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        prefs = Prefs(this)
        queue = parseQueue(intent.getStringExtra(EXTRA_QUEUE) ?: "[]")
        if (queue.isEmpty()) { finish(); return }
        val start = intent.getIntExtra(EXTRA_INDEX, 0).coerceIn(queue.indices)
        val resume = intent.getBooleanExtra(EXTRA_RESUME, true)
        val api = prefs.api()

        val http = DefaultHttpDataSource.Factory()
            .setUserAgent("TicoVibes-Android")
            .setAllowCrossProtocolRedirects(true)
            .setDefaultRequestProperties(api.headers)
        player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(http))
            .setSeekBackIncrementMs(10_000)
            .setSeekForwardIncrementMs(10_000)
            .setHandleAudioBecomingNoisy(true)
            .build()

        view = PlayerView(this).apply {
            player = this@PlayerActivity.player
            keepScreenOn = true
            setShowNextButton(queue.size > 1)
            setShowPreviousButton(queue.size > 1)
            defaultArtwork = ContextCompat.getDrawable(this@PlayerActivity, R.drawable.tv_banner)
            controllerShowTimeoutMs = 4000
        }
        setContentView(view)

        player.setMediaItems(queue.map { mediaItemFor(it, direct = true) }, start,
            if (resume) prefs.position(queue[start].id) else 0L)
        player.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                // Al pasar al siguiente episodio, retomar donde quedó si lo había empezado.
                val id = mediaItem?.mediaId ?: return
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) {
                    val p = prefs.position(id)
                    if (p > 0) player.seekTo(p)
                }
            }

            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) { savePosition(); finish() }
            }

            override fun onPlayerError(error: PlaybackException) = handleError(error)
        })
        session = MediaSession.Builder(this, player).build()
        player.prepare()
        player.playWhenReady = true
    }

    private fun mediaItemFor(e: QueueEntry, direct: Boolean, startSeconds: Long = 0): MediaItem {
        val api = prefs.api()
        val item = Item(e.id, if (e.audio) "audio" else "video", e.title, e.subtitle, "", "", 0, 0,
            e.needsTranscode, null, null, null, null, null, null)
        return MediaItem.Builder()
            .setMediaId(e.id)
            .setUri(Uri.parse(api.streamUrl(item, direct, startSeconds)))
            .setMediaMetadata(MediaMetadata.Builder().setTitle(e.title).setSubtitle(e.subtitle).setArtist(e.subtitle).build())
            .build()
    }

    /**
     * Si el dispositivo no puede leer el MKV original (p. ej. audio DTS), se pide al servidor
     * la versión convertida por ffmpeg desde el mismo minuto.
     */
    private fun handleError(error: PlaybackException) {
        val idx = player.currentMediaItemIndex
        val e = queue.getOrNull(idx)
        if (e != null && e.needsTranscode && fellBack.add(e.id)) {
            val sec = player.currentPosition / 1000
            Toast.makeText(this, "Convirtiendo en el servidor…", Toast.LENGTH_SHORT).show()
            player.replaceMediaItem(idx, mediaItemFor(e, direct = false, startSeconds = sec))
            player.seekTo(idx, C.TIME_UNSET)
            player.prepare()
            player.play()
            return
        }
        Toast.makeText(this, "No se pudo reproducir: ${error.errorCodeName}", Toast.LENGTH_LONG).show()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // Con los controles ocultos, ◀ ▶ del control remoto saltan 10 segundos.
        if (event.action == KeyEvent.ACTION_DOWN && !view.isControllerFullyVisible) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_DPAD_LEFT -> { player.seekBack(); view.showController(); return true }
                KeyEvent.KEYCODE_DPAD_RIGHT -> { player.seekForward(); view.showController(); return true }
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> { view.showController(); return true }
            }
        }
        return view.dispatchKeyEvent(event) || super.dispatchKeyEvent(event)
    }

    private fun savePosition() {
        if (!::player.isInitialized) return
        val id = player.currentMediaItem?.mediaId ?: return
        val entry = queue.firstOrNull { it.id == id } ?: return
        if (entry.audio) return // en música no se guarda progreso
        // En la versión convertida al vuelo la posición es relativa al punto de inicio; no se guarda.
        if (id in fellBack) return
        val dur = player.duration.takeIf { it != C.TIME_UNSET } ?: 0L
        prefs.savePosition(id, player.currentPosition, dur)
    }

    override fun onStart() { super.onStart(); handler.post(saver) }

    override fun onStop() {
        super.onStop()
        handler.removeCallbacks(saver)
        savePosition()
        if (::player.isInitialized && !(queue.firstOrNull()?.audio ?: false)) player.pause()
    }

    override fun onDestroy() {
        session?.release()
        if (::player.isInitialized) player.release()
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_QUEUE = "queue"
        private const val EXTRA_INDEX = "index"
        private const val EXTRA_RESUME = "resume"

        fun intent(ctx: Context, items: List<Item>, index: Int, resume: Boolean): Intent {
            val arr = JSONArray()
            items.forEach {
                arr.put(JSONObject()
                    .put("id", it.id)
                    .put("title", it.title)
                    .put("subtitle", it.series ?: it.folder)
                    .put("nt", it.needsTranscode)
                    .put("audio", it.isAudio))
            }
            return Intent(ctx, PlayerActivity::class.java)
                .putExtra(EXTRA_QUEUE, arr.toString())
                .putExtra(EXTRA_INDEX, index)
                .putExtra(EXTRA_RESUME, resume)
        }

        private fun parseQueue(json: String): List<QueueEntry> {
            val arr = JSONArray(json)
            return (0 until arr.length()).map {
                val o = arr.getJSONObject(it)
                QueueEntry(o.getString("id"), o.optString("title"), o.optString("subtitle"), o.optBoolean("nt"), o.optBoolean("audio"))
            }
        }
    }
}
