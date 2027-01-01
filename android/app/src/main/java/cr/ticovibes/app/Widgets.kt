package cr.ticovibes.app

import kotlinx.coroutines.launch
import cr.ticovibes.app.data.resolve
import cr.ticovibes.app.data.songs
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.OptIn
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.ui.songsOf
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import androidx.media3.common.MediaItem as PlayerItem

/**
 * Widgets de la pantalla de inicio, iguales a los del iPhone:
 * «Reproduciendo» (carátula, canción, anterior / pausa / siguiente) y
 * «Seguir escuchando» (lo último que se escuchó y, en grande, «Tus playlists»; tocar uno lo pone a sonar).
 */
class NowPlayingWidget : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) = Widgets.updateNowPlaying(ctx)
}

class SeguirWidget : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
        Widgets.updateSeguir(ctx)
        Widgets.publishFavorites(ctx) // recién puesto con la app abierta
    }
    override fun onAppWidgetOptionsChanged(ctx: Context, mgr: AppWidgetManager, id: Int, options: Bundle) = Widgets.updateSeguir(ctx)
}

@OptIn(UnstableApi::class)
object Widgets {
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.Main)
    private const val EXTRA_TOCAR = "tocar"

    private fun flags() = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)

    private fun ids(ctx: Context, cls: Class<*>): IntArray =
        runCatching { AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, cls)) }.getOrDefault(IntArray(0))

    // ---------- Reproduciendo ----------

    private var lastArtUri: String? = null
    private var lastArt: Bitmap? = null

    /** Los botones mandan las mismas teclas que los audífonos: el reproductor las atiende aunque la app esté cerrada. */
    private fun mediaKey(ctx: Context, code: Int): PendingIntent {
        val i = Intent(Intent.ACTION_MEDIA_BUTTON).setClass(ctx, TicoMediaButtonReceiver::class.java)
            .putExtra(Intent.EXTRA_KEY_EVENT, KeyEvent(KeyEvent.ACTION_DOWN, code))
        return PendingIntent.getBroadcast(ctx, code, i, flags())
    }

    private fun openApp(ctx: Context): PendingIntent =
        PendingIntent.getActivity(ctx, 1, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags())

    fun updateNowPlaying(ctx: Context, p: Player? = MusicService.instance) {
        val app = ctx.applicationContext
        val ids = ids(app, NowPlayingWidget::class.java)
        if (ids.isEmpty()) return
        val item = p?.currentMediaItem
        val md = item?.mediaMetadata
        val v = RemoteViews(app.packageName, R.layout.widget_ahora)
        v.setTextViewText(R.id.w_title, md?.title?.toString()?.ifEmpty { null } ?: "TicoVibes")
        v.setTextViewText(R.id.w_artist, if (md == null) "Pon música en la app" else (md.artist ?: md.subtitle ?: "").toString())
        v.setImageViewResource(R.id.w_play, if (p?.isPlaying == true) R.drawable.ic_w_pause else R.drawable.ic_w_play)
        v.setOnClickPendingIntent(R.id.w_prev, mediaKey(app, KeyEvent.KEYCODE_MEDIA_PREVIOUS))
        v.setOnClickPendingIntent(R.id.w_play, mediaKey(app, if (p?.isPlaying == true) KeyEvent.KEYCODE_MEDIA_PAUSE else KeyEvent.KEYCODE_MEDIA_PLAY))
        v.setOnClickPendingIntent(R.id.w_next, mediaKey(app, KeyEvent.KEYCODE_MEDIA_NEXT))
        v.setOnClickPendingIntent(R.id.w_root, openApp(app))
        val artUri = (md?.artworkUri ?: md?.extras?.getString("logo")?.let(android.net.Uri::parse))?.toString()
        if (artUri != null && artUri == lastArtUri && lastArt != null) v.setImageViewBitmap(R.id.w_art, lastArt)
        else v.setImageViewResource(R.id.w_art, R.drawable.ic_w_music)
        AppWidgetManager.getInstance(app).updateAppWidget(ids, v)
        if (artUri != null && artUri != lastArtUri) {
            lastArtUri = artUri; lastArt = null
            io.execute {
                val bmp = download(app, artUri)
                main.post { if (lastArtUri == artUri && bmp != null) { lastArt = bmp; updateNowPlaying(app) } }
            }
        }
    }

    /** Lo conecta el servicio de música: cada cambio de canción o de pausa se ve en el widget. */
    fun watch(ctx: Context, p: Player) {
        val app = ctx.applicationContext
        p.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: PlayerItem?, reason: Int) = updateNowPlaying(app, p)
            override fun onIsPlayingChanged(isPlaying: Boolean) = updateNowPlaying(app, p)
            override fun onMediaMetadataChanged(mediaMetadata: androidx.media3.common.MediaMetadata) = updateNowPlaying(app, p)
        })
    }

    // ---------- Seguir escuchando ----------

    private const val MAX = 8
    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences("seguir_escuchando", Context.MODE_PRIVATE)
    private fun tileFile(ctx: Context, id: String): File =
        File(ctx.applicationContext.filesDir, "tiles").apply { mkdirs() }
            .resolve(id.map { if (it.isLetterOrDigit()) it else '_' }.joinToString("") + ".jpg")

    private fun list(ctx: Context, key: String): MutableList<JSONObject> {
        val arr = runCatching { JSONArray(prefs(ctx).getString(key, "[]")) }.getOrDefault(JSONArray())
        return (0 until arr.length()).map { arr.getJSONObject(it) }.toMutableList()
    }

    private fun saveList(ctx: Context, key: String, l: List<JSONObject>) {
        prefs(ctx).edit().putString(key, JSONArray(l).toString()).apply()
    }

    private fun tile(id: String, title: String, subtitle: String, icon: String) =
        JSONObject().put("id", id).put("title", title).put("subtitle", subtitle).put("icon", icon)

    private fun remember(ctx: Context, t: JSONObject, art: String?) {
        val app = ctx.applicationContext
        val l = list(app, "recientes")
        l.removeAll { it.optString("id") == t.optString("id") }
        l.add(0, t)
        while (l.size > MAX) tileFile(app, l.removeAt(l.lastIndex).optString("id")).delete()
        saveList(app, "recientes", l)
        updateSeguir(app)
        saveImage(app, t.optString("id"), art)
    }

    /** Música de la biblioteca: cuenta si es un álbum completo o una playlist (no un Aleatorio ni una mezcla). */
    fun recordSongs(ctx: Context, items: List<MediaItem>) {
        val songs = items.filter { it.isAudio }
        if (songs.isEmpty() || songs.size != items.size) return
        val api = runCatching { Prefs(ctx).api() }.getOrNull() ?: return
        val ids = songs.map { it.id }
        val pl = (MyMusic.playlists + MyMusic.shared).firstOrNull { it.songs.isNotEmpty() && it.songs == ids }
        val album = songs.first().album
        val t = when {
            pl != null -> tile("p:${pl.id}", pl.name, "Playlist", "playlist")
            songs.size > 1 && album != null && songs.all { it.album == album } ->
                tile("a:$album|${songs.first().artist ?: ""}", album, songs.first().artist ?: "", "album")
            else -> return
        }
        t.put("kind", "songs").put("items", JSONArray(songs.take(400).map { it.toJson() }))
        remember(ctx, t, api.posterUrl(songs.first()))
    }

    /** Radio, podcasts y audiolibros (van directo al reproductor de música). */
    fun recordPlayer(ctx: Context, items: List<PlayerItem>, index: Int) {
        val cur = items.getOrNull(index) ?: return
        val md = cur.mediaMetadata
        val ex = md.extras
        val listen = ex?.getString("listen")
        val t = when {
            ex?.getBoolean("radio") == true -> tile("r:${cur.mediaId}", md.title?.toString() ?: "Radio", "Radio", "radio")
            listen != null && listen.startsWith("b:") ->
                tile(listen, md.albumTitle?.toString() ?: "Audiolibro", md.artist?.toString() ?: "Audiolibro", "book")
            listen != null -> tile(listen, md.title?.toString() ?: "Episodio", md.albumTitle?.toString() ?: "Podcast", "podcast")
            else -> return
        }
        val arr = JSONArray()
        items.take(400).forEach { LastQueue.toJson(ctx, it)?.let { o -> arr.put(o) } }
        t.put("kind", "player").put("index", index.coerceAtMost(arr.length() - 1)).put("items", arr)
        val art = md.artworkUri?.toString() ?: ex?.getString("logo")
        remember(ctx, t, art)
    }

    /** Las primeras playlists propias, para «Tus playlists» (se guarda su fila para tocarla con la app cerrada). */
    fun publishFavorites(ctx: Context, library: Library? = RemoteControl.library) {
        val lib = library ?: return
        val app = ctx.applicationContext
        val api = runCatching { Prefs(app).api() }.getOrNull() ?: return
        if (lib.catalogOnly) {
            // Solo si el widget está puesto: así el arranque no pide canciones que nadie ve.
            if (ids(app, SeguirWidget::class.java).isEmpty()) return
            scope.launch {
                val first = MyMusic.playlists.filter { it.songs.isNotEmpty() }.take(4)
                runCatching { api.resolve(lib, first.flatMap { it.songs.take(60) }) }
                    .onSuccess { if (RemoteControl.library === lib) saveFavorites(app, lib, api) }
            }
        } else saveFavorites(app, lib, api)
    }

    private fun saveFavorites(app: Context, lib: Library, api: cr.ticovibes.app.data.Api) {
        val favs = MyMusic.playlists.mapNotNull { p ->
            val songs = lib.songsOf(p)
            if (songs.isEmpty()) null
            else tile("f:${p.id}", p.name, "${if (lib.catalogOnly) p.songs.size else songs.size} canciones", "playlist")
                .put("kind", "songs").put("items", JSONArray(songs.take(400).map { it.toJson() }))
                .also { it.put("art", api.posterUrl(songs.first()) ?: "") }
        }.take(4)
        saveList(app, "favoritas", favs)
        updateSeguir(app)
        favs.forEach { saveImage(app, it.optString("id"), it.optString("art").ifEmpty { null }) }
    }

    fun clear(ctx: Context) {
        prefs(ctx).edit().clear().apply()
        File(ctx.applicationContext.filesDir, "tiles").deleteRecursively()
        updateSeguir(ctx)
    }

    private fun saveImage(ctx: Context, id: String, url: String?) {
        if (url == null) return
        io.execute {
            val bmp = download(ctx, url) ?: return@execute
            runCatching {
                val small = Bitmap.createScaledBitmap(bmp, 200, (200f * bmp.height / bmp.width.coerceAtLeast(1)).toInt().coerceAtLeast(1), true)
                tileFile(ctx, id).outputStream().use { small.compress(Bitmap.CompressFormat.JPEG, 82, it) }
            }
            main.post { updateSeguir(ctx) }
        }
    }

    /** Baja una imagen; a las del servidor de TicoVibes les pone la sesión. */
    private fun download(ctx: Context, url: String): Bitmap? = runCatching {
        if (url.startsWith("file:")) return@runCatching BitmapFactory.decodeFile(android.net.Uri.parse(url).path)
        val api = Prefs(ctx).api()
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 8000; conn.readTimeout = 10000
        if (url.startsWith(api.baseUrl)) api.headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
        conn.inputStream.use { s ->
            val opts = BitmapFactory.Options().apply { inSampleSize = 2 }
            BitmapFactory.decodeStream(s, null, opts)
        }
    }.getOrNull()

    private val rows = listOf(
        listOf(R.id.t00, R.id.t01, R.id.t02, R.id.t03),
        listOf(R.id.t10, R.id.t11, R.id.t12, R.id.t13),
    )
    private val imgs = listOf(
        listOf(R.id.t00_img, R.id.t01_img, R.id.t02_img, R.id.t03_img),
        listOf(R.id.t10_img, R.id.t11_img, R.id.t12_img, R.id.t13_img),
    )
    private val txts = listOf(
        listOf(R.id.t00_txt, R.id.t01_txt, R.id.t02_txt, R.id.t03_txt),
        listOf(R.id.t10_txt, R.id.t11_txt, R.id.t12_txt, R.id.t13_txt),
    )

    fun updateSeguir(ctx: Context) {
        val app = ctx.applicationContext
        val mgr = AppWidgetManager.getInstance(app)
        val ids = ids(app, SeguirWidget::class.java)
        if (ids.isEmpty()) return
        val data = listOf(list(app, "recientes"), list(app, "favoritas"))
        for (wid in ids) {
            // Alto chico: solo «Seguir escuchando»; grande: también «Tus playlists», como en el iPhone.
            val big = (mgr.getAppWidgetOptions(wid)?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT) ?: 0) >= 220
            val v = RemoteViews(app.packageName, R.layout.widget_seguir)
            v.setOnClickPendingIntent(R.id.w_root, openApp(app))
            for (r in 0..1) {
                val show = r == 0 || big
                val tiles = data[r].take(4)
                v.setViewVisibility(if (r == 0) R.id.h0 else R.id.h1, if (show) View.VISIBLE else View.GONE)
                v.setViewVisibility(if (r == 0) R.id.e0 else R.id.e1, if (show && tiles.isEmpty()) View.VISIBLE else View.GONE)
                v.setViewVisibility(if (r == 0) R.id.r0 else R.id.r1, if (show && tiles.isNotEmpty()) View.VISIBLE else View.GONE)
                for (i in 0..3) {
                    val t = tiles.getOrNull(i)
                    v.setViewVisibility(rows[r][i], if (t != null) View.VISIBLE else View.INVISIBLE)
                    if (t == null) continue
                    val id = t.optString("id")
                    v.setTextViewText(txts[r][i], t.optString("title"))
                    val f = tileFile(app, id)
                    val bmp = if (f.exists()) BitmapFactory.decodeFile(f.path) else null
                    if (bmp != null) v.setImageViewBitmap(imgs[r][i], bmp) else v.setImageViewResource(imgs[r][i], R.drawable.ic_w_music)
                    val open = Intent(app, MainActivity::class.java)
                        .setAction("cr.ticovibes.app.TOCAR.$id") // una acción por cuadrito, para que Android no los junte
                        .putExtra(EXTRA_TOCAR, (if (r == 0) "r:" else "f:") + id)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    v.setOnClickPendingIntent(rows[r][i], PendingIntent.getActivity(app, id.hashCode() + r, open, flags()))
                }
            }
            mgr.updateAppWidget(wid, v)
        }
    }

    /** MainActivity: ¿lo abrió un cuadrito del widget? Lo pone a sonar. */
    fun handle(ctx: Context, intent: Intent?, playSongs: (List<MediaItem>) -> Unit): Boolean {
        val which = intent?.getStringExtra(EXTRA_TOCAR) ?: return false
        intent.removeExtra(EXTRA_TOCAR)
        val key = if (which.startsWith("f:")) "favoritas" else "recientes"
        val id = which.substring(2)
        val t = list(ctx, key).firstOrNull { it.optString("id") == id } ?: return true
        val arr = t.optJSONArray("items") ?: return true
        if (t.optString("kind") == "songs") {
            // Una playlist se arma con lo que tiene hoy (pudo cambiar desde la última vez).
            val plId = id.removePrefix("p:").removePrefix("f:")
            val now = if (id.startsWith("p:") || id.startsWith("f:"))
                MyMusic.playlists.plus(MyMusic.shared).firstOrNull { it.id == plId } else null
            val saved = (0 until arr.length()).map { MediaItem.fromJson(arr.getJSONObject(it)) }
            val lib = RemoteControl.library
            if (now == null || lib == null) playSongs(saved)
            else scope.launch {
                val songs = runCatching { Prefs(ctx).api().songs(lib, now.songs) }.getOrNull().orEmpty()
                playSongs(songs.ifEmpty { saved })
            }
        } else {
            val items = (0 until arr.length()).map { LastQueue.fromJson(arr.getJSONObject(it)) }
            val index = t.optInt("index").coerceIn(0, (items.size - 1).coerceAtLeast(0))
            if (items.isEmpty()) return true
            if (Listen.isListen(items[index])) Listen.play(ctx, items, index)
            else {
                val p = MusicService.player(ctx)
                MusicService.refreshAuth(ctx)
                MusicService.endlessPool = null
                p.shuffleModeEnabled = false
                p.repeatMode = Player.REPEAT_MODE_ALL
                p.setMediaItems(items, index, 0L)
                p.prepare(); p.play()
                MusicService.connect(ctx)
                ctx.startActivity(PlayerActivity.attachIntent(ctx))
                recordPlayer(ctx, items, index)
            }
        }
        return true
    }
}
