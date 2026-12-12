package cr.ticovibes.app

import android.content.Context
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.Player
import androidx.mediarouter.media.MediaRouteSelector
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaQueueData
import com.google.android.gms.cast.MediaQueueItem
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.images.WebImage
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.ui.Device
import cr.ticovibes.app.ui.artistName

/** Configuración de Google Cast: usa el receptor de medios estándar de Google (no hace falta registrar nada). */
class CastOptionsProvider : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions =
        CastOptions.Builder().setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID).build()
    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null
}

/**
 * Mandar la música a un Chromecast, Google TV o bocina con Google (como AirPlay en el iPhone).
 * Al conectarse, la fila que suena pasa al aparato y el teléfono se pausa; al desconectarse, el teléfono
 * sigue desde la misma canción y el mismo segundo. El Chromecast pide la música directo al servidor, así
 * que tiene que estar en la misma red de la casa. En Fire TV (sin servicios de Google) no aparece.
 */
object Cast {
    private const val TAG = "TicoCast"
    var available by mutableStateOf(false)
        private set
    /** Nombre del aparato al que se está mandando (null = suena en el teléfono). */
    var deviceName by mutableStateOf<String?>(null)
        private set
    var routes by mutableStateOf<List<MediaRouter.RouteInfo>>(emptyList())
        private set

    private var ctx: CastContext? = null
    private var app: Context? = null
    private var lastId: String? = null
    private var lastPosMs = 0L
    private val selector by lazy {
        MediaRouteSelector.Builder().addControlCategory(CastMediaControlIntent.categoryForCast(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID)).build()
    }
    private val routerCallback = object : MediaRouter.Callback() {
        override fun onRouteAdded(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh(router)
        override fun onRouteRemoved(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh(router)
        override fun onRouteChanged(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh(router)
    }

    /** Se llama al abrir el reproductor. Sin servicios de Google (Fire TV) no hace nada. */
    @Suppress("DEPRECATION")
    fun init(context: Context) {
        if (ctx != null) return
        val a = context.applicationContext
        app = a
        if (Device.isTv || android.os.Build.VERSION.SDK_INT < 23) return
        val ok = runCatching { GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(a) == ConnectionResult.SUCCESS }.getOrDefault(false)
        if (!ok) return
        ctx = runCatching { CastContext.getSharedInstance(a) }.onFailure { Log.w(TAG, "Sin Cast: ${it.message}") }.getOrNull() ?: return
        ctx!!.sessionManager.addSessionManagerListener(listener, CastSession::class.java)
        available = true
        ctx!!.sessionManager.currentCastSession?.let { deviceName = it.castDevice?.friendlyName }
    }

    /** Mientras el menú está abierto se buscan aparatos en la red. */
    fun startDiscovery(context: Context) {
        init(context)
        if (!available) return
        val r = MediaRouter.getInstance(context)
        r.addCallback(selector, routerCallback, MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN)
        refresh(r)
    }

    fun stopDiscovery(context: Context) {
        if (!available) return
        MediaRouter.getInstance(context).removeCallback(routerCallback)
    }

    private fun refresh(r: MediaRouter) {
        routes = r.routes.filter { !it.isDefault && it.isEnabled && it.matchesSelector(selector) }
    }

    fun select(context: Context, route: MediaRouter.RouteInfo) { MediaRouter.getInstance(context).selectRoute(route) }

    /** Volver a oír en el teléfono. */
    fun disconnect() { ctx?.sessionManager?.endCurrentSession(true) }

    private val listener = object : SessionManagerListener<CastSession> {
        override fun onSessionStarted(session: CastSession, sessionId: String) { started(session) }
        override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) { deviceName = session.castDevice?.friendlyName; watch(session) }
        override fun onSessionEnding(session: CastSession) { remember(session) }
        override fun onSessionEnded(session: CastSession, error: Int) { ended() }
        override fun onSessionStarting(session: CastSession) {}
        override fun onSessionStartFailed(session: CastSession, error: Int) { deviceName = null }
        override fun onSessionResuming(session: CastSession, sessionId: String) {}
        override fun onSessionResumeFailed(session: CastSession, error: Int) { deviceName = null }
        override fun onSessionSuspended(session: CastSession, reason: Int) {}
    }

    /** Película o episodio que se quiere ver en la tele (se manda al conectarse). */
    data class VideoToCast(val id: String, val title: String, val subtitle: String, val startMs: Long)
    private var pendingVideo: VideoToCast? = null

    /**
     * Ver un video en el Chromecast o Google TV: la tele lo pide al servidor convertido a 1080p (HLS), desde el
     * mismo minuto. Si ya hay una tele conectada se manda enseguida; si no, al terminar de conectarse.
     */
    fun castVideo(context: Context, v: VideoToCast, route: MediaRouter.RouteInfo?) {
        init(context)
        pendingVideo = v
        val current = ctx?.sessionManager?.currentCastSession
        if (current != null && (route == null || current.castDevice?.friendlyName == route.name)) loadVideo(current)
        else if (route != null) select(context, route)
    }

    private fun loadVideo(session: CastSession) {
        val v = pendingVideo ?: return
        val a = app ?: return
        val client = session.remoteMediaClient ?: return
        pendingVideo = null
        val api = Prefs(a).api()
        val meta = MediaMetadata(MediaMetadata.MEDIA_TYPE_MOVIE).apply {
            putString(MediaMetadata.KEY_TITLE, v.title)
            if (v.subtitle.isNotBlank()) putString(MediaMetadata.KEY_SUBTITLE, v.subtitle)
            addImage(WebImage(android.net.Uri.parse(api.withToken("${api.baseUrl}/art/${v.id}"))))
        }
        val info = MediaInfo.Builder(api.withToken("${api.baseUrl}/hls/${v.id}/1080/index.m3u8"))
            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
            .setContentType("application/x-mpegURL")
            .setMetadata(meta).build()
        client.load(MediaLoadRequestData.Builder().setMediaInfo(info).setCurrentTime(v.startMs).setAutoplay(true).build())
    }

    private fun started(session: CastSession) {
        deviceName = session.castDevice?.friendlyName
        if (pendingVideo != null) { loadVideo(session); return }
        val a = app ?: return
        val p = MusicService.instance ?: return
        val client = session.remoteMediaClient ?: return
        val lib = RemoteControl.library
        val prefs = Prefs(a)
        val api = prefs.api()
        val ids = (0 until p.mediaItemCount).map { p.getMediaItemAt(it).mediaId }
        val songs = ids.mapNotNull { lib?.byId(it) }.filter { it.isAudio }
        val cur = p.currentMediaItem?.mediaId
        val idx = songs.indexOfFirst { it.id == cur }
        if (songs.isEmpty() || idx < 0) return
        val items = songs.map { s ->
            // Dolby Atmos (E-AC-3) no lo toca el Chromecast común: va la copia estéreo del servidor.
            val url = api.withToken("${api.baseUrl}/stream/${s.id}" + if (s.atmos) "?stereo=1" else "")
            val meta = MediaMetadata(MediaMetadata.MEDIA_TYPE_MUSIC_TRACK).apply {
                putString(MediaMetadata.KEY_TITLE, s.title)
                putString(MediaMetadata.KEY_ARTIST, s.artistName())
                s.album?.let { putString(MediaMetadata.KEY_ALBUM_TITLE, it) }
                api.posterUrl(s)?.let { addImage(WebImage(android.net.Uri.parse(api.withToken(it)))) }
            }
            val info = MediaInfo.Builder(url).setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
                .setContentType(contentType(s)).setMetadata(meta).build()
            MediaQueueItem.Builder(info).setAutoplay(true).build()
        }
        val req = MediaLoadRequestData.Builder()
            .setQueueData(MediaQueueData.Builder().setItems(items).setStartIndex(idx).build())
            .setCurrentTime(p.currentPosition).setAutoplay(true).build()
        client.load(req)
        p.pause()
        watch(session)
    }

    private fun contentType(s: cr.ticovibes.app.data.MediaItem): String = when {
        s.atmos -> "audio/mp4"
        s.mime.startsWith("audio/") -> s.mime
        s.ext.equals("flac", true) || s.ext.equals(".flac", true) -> "audio/flac"
        s.ext.equals("mp3", true) || s.ext.equals(".mp3", true) -> "audio/mpeg"
        else -> "audio/mp4"
    }

    /** Se anota qué suena en el Chromecast para seguir desde ahí al desconectarse. */
    private fun watch(session: CastSession) {
        session.remoteMediaClient?.addProgressListener({ pos, _ ->
            lastPosMs = pos
            session.remoteMediaClient?.currentItem?.media?.contentId?.let { lastId = it.substringAfter("/stream/").substringBefore('?') }
        }, 1000)
    }

    private fun remember(session: CastSession) {
        val c = session.remoteMediaClient ?: return
        lastPosMs = c.approximateStreamPosition
        c.currentItem?.media?.contentId?.let { lastId = it.substringAfter("/stream/").substringBefore('?') }
    }

    private fun ended() {
        deviceName = null
        val p = MusicService.instance ?: return
        val id = lastId ?: return
        val i = (0 until p.mediaItemCount).firstOrNull { p.getMediaItemAt(it).mediaId == id } ?: return
        p.seekTo(i, lastPosMs)
        lastId = null
    }
}
