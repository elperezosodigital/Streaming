package cr.ticovibes.app

import cr.ticovibes.app.data.startLibrary
import cr.ticovibes.app.data.item
import android.app.Activity
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.dreams.DreamService
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.annotation.OptIn
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import androidx.tvprovider.media.tv.TvContractCompat
import androidx.tvprovider.media.tv.WatchNextProgram
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.launch
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/*
 * Video y TV en vivo (2026-12): modo cine, «Continuar viendo» en la pantalla principal del Fire TV,
 * el protector de pantalla con fondos de películas y ver varios canales a la vez.
 */

private fun dp(ctx: Context, v: Int) = (v * ctx.resources.displayMetrics.density).toInt()

private fun boxBg(ctx: Context, color: Int, stroke: Int = 0x66FFFFFF) = GradientDrawable().apply {
    setColor(color); cornerRadius = 6 * ctx.resources.displayMetrics.density
    setStroke(dp(ctx, 1), stroke)
}

/**
 * Modo cine: antes de la película pasan 1 a 3 tráilers de otras películas de la biblioteca (las que no ha visto
 * y se parecen). «Saltar tráilers» va directo a la película; Atrás no pone nada.
 */
@OptIn(UnstableApi::class)
class CineActivity : Activity() {
    private var player: ExoPlayer? = null
    private val handler = Handler(Looper.getMainLooper())
    private var started = false
    private var label: TextView? = null
    private var trailers: List<cr.ticovibes.app.data.Api.CinemaTrailer> = emptyList()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val api = Prefs(this).api()
        val movieId = runCatching {
            JSONArray(intent.getStringExtra(PlayerActivity.EXTRA_QUEUE) ?: "[]").getJSONObject(intent.getIntExtra(PlayerActivity.EXTRA_INDEX, 0)).getString("id")
        }.getOrNull()
        if (movieId == null) { startMovie(); return }
        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        val view = PlayerView(this).apply { useController = false; setBackgroundColor(Color.BLACK) }
        root.addView(view, FrameLayout.LayoutParams(-1, -1))
        label = TextView(this).apply {
            textSize = 16f; setTextColor(Color.WHITE)
            setPadding(dp(context, 12), dp(context, 6), dp(context, 12), dp(context, 6))
            background = boxBg(context, 0xAA000000.toInt(), 0x00000000)
            text = "Próximamente en TicoVibes"
        }
        root.addView(label, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.START).apply { val m = dp(this@CineActivity, 24); setMargins(m, m, m, m) })
        val skip = TextView(this).apply {
            textSize = 18f; setTextColor(Color.WHITE); typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(context, 18), dp(context, 10), dp(context, 18), dp(context, 10))
            background = boxBg(context, 0xCC000000.toInt())
            text = "Saltar tráilers  ▶"
            isFocusable = true; isClickable = true
            setOnClickListener { startMovie() }
            setOnFocusChangeListener { v, f -> v.background = boxBg(context, if (f) 0xFFFFFFFF.toInt() else 0xCC000000.toInt()); (v as TextView).setTextColor(if (f) Color.BLACK else Color.WHITE) }
        }
        root.addView(skip, FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.END).apply { val m = dp(this@CineActivity, 32); setMargins(m, m, m, m) })
        setContentView(root)
        skip.requestFocus()
        Thread {
            val list = api.cinemaBlocking(movieId)
            handler.post {
                if (isFinishing || isDestroyed) return@post
                if (list.isEmpty()) { startMovie(); return@post }
                trailers = list
                val p = ExoPlayer.Builder(this).build()
                player = p
                view.player = p
                p.setMediaItems(list.map { MediaItem.Builder().setUri(it.url).setMediaId(it.id).build() })
                p.addListener(object : Player.Listener {
                    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) = updateLabel()
                    override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_ENDED) startMovie() }
                    override fun onPlayerError(error: PlaybackException) {
                        if (p.hasNextMediaItem()) { p.seekToNextMediaItem(); p.prepare(); p.play() } else startMovie()
                    }
                })
                updateLabel()
                p.prepare()
                p.play()
            }
        }.start()
    }

    private fun updateLabel() {
        val p = player ?: return
        val i = p.currentMediaItemIndex
        val t = trailers.getOrNull(i) ?: return
        label?.text = "Próximamente en TicoVibes  ·  Tráiler ${i + 1} de ${trailers.size}  ·  ${t.title}${t.year?.let { " ($it)" } ?: ""}"
    }

    /** La película, sin volver a pasar por el modo cine. */
    private fun startMovie() {
        if (started) return
        started = true
        player?.pause()
        startActivity(Intent(this, PlayerActivity::class.java).putExtras(intent).putExtra(PlayerActivity.EXTRA_NO_CINE, true))
        finish()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // En la tele, el botón de reproducir/pausa del control también salta a la película.
        if (event.action == KeyEvent.ACTION_UP && (event.keyCode == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD || event.keyCode == KeyEvent.KEYCODE_MEDIA_NEXT)) {
            startMovie(); return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onStop() { super.onStop(); player?.pause() }
    override fun onDestroy() { player?.release(); player = null; super.onDestroy() }

    companion object {
        fun intent(ctx: Context, movie: Intent): Intent = Intent(ctx, CineActivity::class.java).putExtras(movie)
    }
}

/**
 * «Continuar viendo» en la pantalla principal del Fire TV / Android TV (fila Watch Next del sistema).
 * Cada película o episodio a medias queda con su póster y, al tocarlo, abre TicoVibes en ese punto
 * (ticovibes://ver/<id>). Al terminarlo se quita. Si el aparato no tiene esa fila, no pasa nada.
 */
object WatchNext {
    private val io = Executors.newSingleThreadExecutor()
    private const val PREFS = "watchnext"

    fun update(ctx: Context, e: PlayerActivity.QueueEntry, posMs: Long, durMs: Long) {
        if (Build.VERSION.SDK_INT < 26 || e.audio) return
        val app = ctx.applicationContext
        val api = Prefs(app).api()
        io.execute {
            runCatching {
                val sp = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                val known = sp.getLong(e.id, -1L)
                val finished = durMs > 0 && posMs > durMs * 0.95
                if (finished) {
                    if (known >= 0) app.contentResolver.delete(TvContractCompat.buildWatchNextProgramUri(known), null, null)
                    sp.edit().remove(e.id).apply()
                    return@runCatching
                }
                val program = WatchNextProgram.Builder()
                    .setType(if (e.isEpisode) TvContractCompat.PreviewProgramColumns.TYPE_TV_EPISODE else TvContractCompat.PreviewProgramColumns.TYPE_MOVIE)
                    .setWatchNextType(TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_CONTINUE)
                    .setLastEngagementTimeUtcMillis(System.currentTimeMillis())
                    .setTitle(if (e.isEpisode) e.subtitle.ifBlank { e.title } else e.title)
                    .apply { if (e.isEpisode) setEpisodeTitle(e.title) }
                    .setLastPlaybackPositionMillis(posMs.toInt())
                    .setDurationMillis(durMs.coerceAtMost(Int.MAX_VALUE.toLong()).toInt())
                    .setPosterArtUri(Uri.parse(api.withToken("${api.baseUrl}/art/${e.id}?type=backdrop")))
                    .setPosterArtAspectRatio(TvContractCompat.PreviewProgramColumns.ASPECT_RATIO_16_9)
                    .setIntentUri(Uri.parse("ticovibes://ver/${e.id}"))
                    .setInternalProviderId(e.id)
                    .build()
                val values = program.toContentValues()
                val updated = known >= 0 && app.contentResolver.update(TvContractCompat.buildWatchNextProgramUri(known), values, null, null) > 0
                if (!updated) {
                    val uri = app.contentResolver.insert(TvContractCompat.WatchNextPrograms.CONTENT_URI, values) ?: return@runCatching
                    sp.edit().putLong(e.id, ContentUris.parseId(uri)).apply()
                }
            }
        }
    }
}

/** Abre una película o un episodio desde afuera de la app (fila «Continuar viendo» del Fire TV): ticovibes://ver/<id>. */
class DeepLinkActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent?.data?.takeIf { it.scheme == "ticovibes" && it.host == "ver" }?.lastPathSegment?.takeIf { Regex("^[a-f0-9]{16}$").matches(it) }
        val prefs = Prefs(this)
        if (id == null || !prefs.isLoggedIn) { startActivity(Intent(this, MainActivity::class.java)); finish(); return }
        lifecycleScope.launch {
            val lib = RemoteControl.library ?: runCatching { prefs.api().startLibrary() }.getOrNull()?.also { RemoteControl.library = it }
            val item = lib?.let { runCatching { prefs.api().item(it, id) }.getOrNull() }
            if (lib == null || item == null) {
                Toast.makeText(this@DeepLinkActivity, "No se encontró ese video en el servidor", Toast.LENGTH_LONG).show()
                startActivity(Intent(this@DeepLinkActivity, MainActivity::class.java))
            } else {
                val q = runCatching { cr.ticovibes.app.ui.loadQueue(prefs.api(), lib, item) }.getOrDefault(listOf(item))
                startActivity(PlayerActivity.intent(this@DeepLinkActivity, q, q.indexOfFirst { it.id == item.id }.coerceAtLeast(0), true))
            }
            finish()
        }
    }
}

/** Baja una imagen del server (con la sesión) y la achica si hace falta. */
internal fun loadBitmap(url: String, headers: Map<String, String>, maxW: Int = 1920): Bitmap? = runCatching {
    val conn = URL(url).openConnection() as HttpURLConnection
    try {
        conn.connectTimeout = 8000; conn.readTimeout = 20000
        headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
        if (conn.responseCode !in 200..299) return@runCatching null
        val bytes = conn.inputStream.use { it.readBytes() }
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
        var sample = 1
        while (o.outWidth / (sample * 2) >= maxW) sample *= 2
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
    } finally { conn.disconnect() }
}.getOrNull()

/**
 * Protector de pantalla (Daydream) con los fondos de las películas y series de la biblioteca: cada 12 segundos
 * cambia de imagen, con el título, el año y su lema. Se elige en Ajustes del aparato > Protector de pantalla
 * (donde el aparato lo permite). Dentro de la app, la tele muestra lo mismo tras 5 minutos sin tocar el control.
 */
class Protector : DreamService() {
    private val handler = Handler(Looper.getMainLooper())
    private var list: List<cr.ticovibes.app.data.Api.Backdrop> = emptyList()
    private var index = 0
    private var image: ImageView? = null
    private var title: TextView? = null
    private var tagline: TextView? = null
    @Volatile private var running = false

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        isInteractive = false
        isFullscreen = true
        val ctx = this
        val root = FrameLayout(ctx).apply { setBackgroundColor(Color.BLACK) }
        image = ImageView(ctx).apply { scaleType = ImageView.ScaleType.CENTER_CROP; alpha = 0f }
        root.addView(image, FrameLayout.LayoutParams(-1, -1))
        root.addView(View(ctx).apply {
            background = GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, intArrayOf(0xE6000000.toInt(), 0x00000000))
        }, FrameLayout.LayoutParams(-1, dp(ctx, 260), Gravity.BOTTOM))
        val text = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            title = TextView(ctx).apply { textSize = 34f; setTextColor(Color.WHITE); typeface = Typeface.DEFAULT_BOLD; text = "TicoVibes" }
            tagline = TextView(ctx).apply { textSize = 18f; setTextColor(0xDDFFFFFF.toInt()) }
            addView(title); addView(tagline)
        }
        root.addView(text, FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.START).apply { val m = dp(ctx, 48); setMargins(m, m, m, m) })
        setContentView(root)
    }

    override fun onDreamingStarted() {
        super.onDreamingStarted()
        running = true
        val prefs = Prefs(this)
        if (!prefs.isLoggedIn) return
        val api = prefs.api()
        Thread {
            list = api.backdropsBlocking()
            handler.post { next(api) }
        }.start()
    }

    private fun next(api: cr.ticovibes.app.data.Api) {
        if (!running || list.isEmpty()) return
        val f = list[index % list.size]
        index++
        Thread {
            val bmp = loadBitmap(f.image, api.headers)
            handler.post {
                if (!running) return@post
                if (bmp != null) {
                    image?.animate()?.alpha(0f)?.setDuration(700)?.withEndAction {
                        image?.setImageBitmap(bmp)
                        title?.text = f.title + (f.year?.let { " ($it)" } ?: "")
                        tagline?.text = f.tagline ?: ""
                        image?.animate()?.alpha(1f)?.setDuration(1200)?.start()
                    }?.start()
                }
                handler.postDelayed({ next(api) }, if (bmp == null) 2_000 else 12_000)
            }
        }.start()
    }

    override fun onDreamingStopped() {
        running = false
        handler.removeCallbacksAndMessages(null)
        super.onDreamingStopped()
    }
}

/**
 * Ver varios canales en vivo a la vez: 2 (uno al lado del otro) o 4 (cuadrícula). Solo se oye el elegido:
 * en la tele se mueve con las flechas y OK lo abre en grande; en el celular o la tablet se toca.
 */
@OptIn(UnstableApi::class)
class MultiTvActivity : Activity() {
    private val players = mutableListOf<ExoPlayer>()
    private val cells = mutableListOf<FrameLayout>()
    private var urls: List<String> = emptyList()
    private var names: List<String> = emptyList()
    private var active = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        urls = intent.getStringArrayExtra(EXTRA_URLS)?.toList().orEmpty().filter { it.startsWith("https://") }.take(4)
        names = intent.getStringArrayExtra(EXTRA_NAMES)?.toList().orEmpty()
        if (urls.size < 2) { finish(); return }
        val cols = 2
        val rows = (urls.size + 1) / 2
        val grid = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(Color.BLACK) }
        for (r in 0 until rows) {
            val line = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            for (c in 0 until cols) {
                val i = r * cols + c
                if (i >= urls.size) { line.addView(View(this), LinearLayout.LayoutParams(0, -1, 1f)); continue }
                val p = ExoPlayer.Builder(this).build()
                players += p
                val cell = FrameLayout(this).apply {
                    setPadding(dp(context, 3), dp(context, 3), dp(context, 3), dp(context, 3))
                    isFocusable = true; isClickable = true
                    setOnFocusChangeListener { _, f -> if (f) select(i) }
                    setOnClickListener { if (active == i) openBig(i) else select(i) }
                }
                val pv = PlayerView(this).apply { useController = false; player = p; isFocusable = false; isClickable = false }
                cell.addView(pv, FrameLayout.LayoutParams(-1, -1))
                cell.addView(TextView(this).apply {
                    text = names.getOrNull(i) ?: "Canal"; textSize = 14f; setTextColor(Color.WHITE)
                    setPadding(dp(context, 8), dp(context, 3), dp(context, 8), dp(context, 3)); background = boxBg(context, 0xAA000000.toInt(), 0x00000000)
                }, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.START).apply { val m = dp(this@MultiTvActivity, 10); setMargins(m, m, m, m) })
                cells += cell
                line.addView(cell, LinearLayout.LayoutParams(0, -1, 1f))
                p.setMediaItem(MediaItem.Builder().setUri(urls[i]).setMimeType(MimeTypes.APPLICATION_M3U8).build())
                p.addListener(object : Player.Listener {
                    override fun onPlayerError(error: PlaybackException) {
                        Toast.makeText(this@MultiTvActivity, "${names.getOrNull(i) ?: "Un canal"} no responde en este momento", Toast.LENGTH_SHORT).show()
                    }
                })
                p.playWhenReady = true
                p.prepare()
            }
            grid.addView(line, LinearLayout.LayoutParams(-1, 0, 1f))
        }
        setContentView(grid)
        select(0)
        cells.firstOrNull()?.requestFocus()
        Toast.makeText(this, "Se oye el canal marcado. Tóquelo otra vez (u OK) para verlo en grande.", Toast.LENGTH_LONG).show()
    }

    private fun select(i: Int) {
        active = i
        players.forEachIndexed { k, p -> p.volume = if (k == i) 1f else 0f }
        cells.forEachIndexed { k, c -> c.setBackgroundColor(if (k == i) 0xFFE0B040.toInt() else Color.BLACK) }
    }

    private fun openBig(i: Int) {
        startActivity(LiveTvActivity.intent(this, urls[i], names.getOrNull(i) ?: "Canal"))
    }

    override fun onStop() { super.onStop(); players.forEach { it.pause() } }
    override fun onStart() { super.onStart(); players.forEach { it.play() } }
    override fun onDestroy() { players.forEach { it.release() }; players.clear(); super.onDestroy() }

    companion object {
        private const val EXTRA_URLS = "urls"
        private const val EXTRA_NAMES = "names"
        fun intent(ctx: Context, urls: List<String>, names: List<String>): Intent =
            Intent(ctx, MultiTvActivity::class.java).putExtra(EXTRA_URLS, urls.toTypedArray()).putExtra(EXTRA_NAMES, names.toTypedArray())
    }
}
