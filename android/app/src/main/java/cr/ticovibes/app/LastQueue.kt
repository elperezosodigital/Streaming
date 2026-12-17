package cr.ticovibes.app

import android.app.Application
import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaButtonReceiver
import androidx.media3.session.MediaSession
import cr.ticovibes.app.data.Prefs
import org.json.JSONArray
import org.json.JSONObject

/**
 * Recuerda la última fila de música (canciones, cuál sonaba y por dónde iba), como Apple Music:
 * al apretar play en los audífonos (o en el carro) aunque la app esté cerrada, sigue donde quedó.
 */
@OptIn(UnstableApi::class)
object LastQueue {
    private const val MAX = 300
    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences("ultima_fila", Context.MODE_PRIVATE)

    fun has(ctx: Context): Boolean = prefs(ctx).getString("items", null) != null

    fun clear(ctx: Context) { prefs(ctx).edit().clear().apply() }

    fun save(ctx: Context, p: Player) {
        val n = p.mediaItemCount
        if (n == 0) { clear(ctx); return }
        val cur = p.currentMediaItemIndex.coerceIn(0, n - 1)
        // Filas muy largas (Aleatorio sin fin): se guarda un tramo alrededor de la que suena.
        val from = (cur - 20).coerceAtLeast(0)
        val to = minOf(n, from + MAX)
        val arr = JSONArray()
        for (i in from until to) {
            arr.put(toJson(ctx, p.getMediaItemAt(i)) ?: continue)
        }
        if (arr.length() == 0) { clear(ctx); return }
        val radio = p.currentMediaItem?.mediaMetadata?.extras?.getBoolean("radio") == true
        prefs(ctx).edit()
            .putString("items", arr.toString())
            .putInt("index", (cur - from).coerceIn(0, arr.length() - 1))
            // La radio en vivo vuelve a sintonizar desde ahora; una canción sigue donde iba.
            .putLong("position", if (radio) 0L else p.currentPosition.coerceAtLeast(0L))
            .apply()
    }

    fun load(ctx: Context): MediaSession.MediaItemsWithStartPosition? {
        val pr = prefs(ctx)
        val arr = runCatching { JSONArray(pr.getString("items", null) ?: return null) }.getOrNull() ?: return null
        val items = (0 until arr.length()).map { fromJson(arr.getJSONObject(it)) }
        if (items.isEmpty()) return null
        return MediaSession.MediaItemsWithStartPosition(items, pr.getInt("index", 0).coerceIn(items.indices), pr.getLong("position", 0L))
    }

    /** Una canción, emisora o episodio del reproductor como JSON (también lo usa el widget «Seguir escuchando»). */
    fun toJson(ctx: Context, m: MediaItem): JSONObject? {
        var uri = m.localConfiguration?.uri?.toString() ?: return null
        // Karaoke (música sin voz): se guarda la canción normal.
        if ("/karaoke/" in uri) uri = runCatching { "${Prefs(ctx).api().baseUrl}/stream/${m.mediaId}" }.getOrNull() ?: return null
        val md = m.mediaMetadata
        return JSONObject()
            .put("id", m.mediaId)
            .put("uri", uri)
            .put("mime", m.localConfiguration?.mimeType ?: "")
            .put("title", md.title?.toString() ?: "")
            .put("subtitle", md.subtitle?.toString() ?: "")
            .put("artist", md.artist?.toString() ?: "")
            .put("album", md.albumTitle?.toString() ?: "")
            .put("art", md.artworkUri?.toString() ?: "")
            .put("atmos", md.extras?.getBoolean("atmos") == true)
            .put("radio", md.extras?.getBoolean("radio") == true)
            .put("logo", md.extras?.getString("logo") ?: "")
            .put("listen", md.extras?.getString("listen") ?: "")
    }

    fun fromJson(o: JSONObject): MediaItem {
        val extras = Bundle().apply {
            putBoolean("atmos", o.optBoolean("atmos"))
            if (o.optBoolean("radio")) { putBoolean("radio", true); putString("logo", o.optString("logo")) }
            o.optString("listen").takeIf { it.isNotEmpty() }?.let { putString("listen", it) }
        }
        return MediaItem.Builder()
            .setMediaId(o.optString("id"))
            .setUri(Uri.parse(o.optString("uri")))
            .apply { o.optString("mime").takeIf { it.isNotEmpty() }?.let { setMimeType(it) } }
            .setMediaMetadata(MediaMetadata.Builder()
                .setTitle(o.optString("title"))
                .setSubtitle(o.optString("subtitle").ifEmpty { null })
                .setArtist(o.optString("artist").ifEmpty { null })
                .setAlbumTitle(o.optString("album").ifEmpty { null })
                .setArtworkUri(o.optString("art").takeIf { it.isNotEmpty() }?.let(Uri::parse))
                .setExtras(extras)
                .build())
            .build()
    }

    /** Guarda la fila al cambiar de canción, al pausar y al cambiar la lista. */
    fun watch(ctx: Context, p: ExoPlayer) {
        val app = ctx.applicationContext
        p.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) = save(app, p)
            override fun onIsPlayingChanged(isPlaying: Boolean) { if (!isPlaying) save(app, p) }
            override fun onTimelineChanged(timeline: androidx.media3.common.Timeline, reason: Int) {
                if (reason == Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED) save(app, p)
            }
        })
    }

    fun isTv(ctx: Context): Boolean =
        (ctx.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager)?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
            ctx.packageManager.hasSystemFeature("amazon.hardware.fire_tv")
}

/**
 * Botón play de los audífonos con la app cerrada: Android lo manda aquí. Solo se arranca la música
 * si hay una fila guardada (si no, Android cerraría el servicio al no sonar nada). En la tele no se usa:
 * allí el control remoto es de la tele y la app vieja de Fire TV se cerraba con servicios en primer plano.
 */
@OptIn(UnstableApi::class)
class TicoMediaButtonReceiver : MediaButtonReceiver() {
    override fun shouldStartForegroundService(intent: Intent): Boolean {
        val ctx = TicoApp.context ?: return false
        return !LastQueue.isTv(ctx) && LastQueue.has(ctx)
    }
}

/** Solo guarda el contexto de la app para el receptor de los audífonos (que no recibe uno). */
class TicoApp : Application() {
    override fun onCreate() {
        super.onCreate(); context = applicationContext
        // Si la app se cae, guarda el error para mostrarlo al abrirla otra vez (en la tele no hay otra forma de verlo).
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            runCatching { java.io.File(filesDir, "ultimo-error.txt").writeText(android.util.Log.getStackTraceString(e).take(6000)) }
            runCatching { Diag.log("cierre", android.util.Log.getStackTraceString(e).take(1500)) }
            prev?.uncaughtException(t, e)
        }
    }
    companion object { @Volatile var context: Context? = null; private set }
}
