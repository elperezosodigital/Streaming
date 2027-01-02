package cr.ticovibes.app

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaController
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import cr.ticovibes.app.data.Prefs

/**
 * Música en segundo plano: el reproductor vive aquí y no en la pantalla, así sigue sonando
 * al salir de la app o apagar la pantalla, con controles en la notificación y en la pantalla de bloqueo.
 */
@OptIn(UnstableApi::class)
class MusicService : MediaLibraryService() {
    private var session: MediaLibrarySession? = null

    override fun onCreate() {
        super.onCreate()
        val open = PendingIntent.getActivity(
            this, 0, PlayerActivity.attachIntent(this),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        // MediaLibrarySession: además de los controles de siempre, Android Auto ve la biblioteca (CarLibrary.kt).
        val car = CarLibrary(this)
        session = MediaLibrarySession.Builder(this, player(this), car).setId("musica").setSessionActivity(open)
            .build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

    /** En Escuchar juntos sigue en primer plano aunque esté en pausa: con el teléfono bloqueado, la música vuelve cuando otro le da play. */
    override fun onUpdateNotification(session: MediaSession, startInForegroundRequired: Boolean) =
        super.onUpdateNotification(session, startInForegroundRequired || Jam.holdsForeground)

    override fun onTaskRemoved(rootIntent: Intent?) {
        val p = instance
        if (p == null || !p.playWhenReady || p.mediaItemCount == 0) stopSelf()
    }

    override fun onDestroy() {
        controller?.let { MediaController.releaseFuture(it) }; controller = null
        session?.release(); session = null
        instance?.release(); instance = null
        KaraokeMode.release()
        super.onDestroy()
    }

    companion object {
        @Volatile var instance: ExoPlayer? = null
            private set
        private var http: DefaultHttpDataSource.Factory? = null
        private var controller: ListenableFuture<MediaController>? = null

        /**
         * Enlaza la app con el servicio por medio de un MediaController. Así Media3 decide cuándo
         * ponerse en primer plano (al sonar) y nunca se pasa el plazo de 5 s de startForegroundService.
         */
        fun connect(context: Context) {
            val app = context.applicationContext
            val current = controller
            if (current != null && !current.isCancelled) {
                val ok = runCatching { current.isDone && current.get().isConnected }.getOrDefault(!current.isDone)
                if (ok) return
            }
            controller = MediaController.Builder(app, SessionToken(app, ComponentName(app, MusicService::class.java))).buildAsync()
        }

        /** Reproductor de música compartido (uno solo para toda la app). */
        fun player(context: Context): ExoPlayer {
            instance?.let { return it }
            val app = context.applicationContext
            appCtx = app
            val factory = DefaultHttpDataSource.Factory().setUserAgent("TicoVibes-Android").setAllowCrossProtocolRedirects(true)
            http = factory
            refreshAuth(app)
            return ExoPlayer.Builder(app)
                .setMediaSourceFactory(DefaultMediaSourceFactory(androidx.media3.datasource.DefaultDataSource.Factory(app, factory)) // también archivos descargados
                    .setLoadErrorHandlingPolicy(MusicLoadErrors { MusicCuts.loadFailed(it) })) // un corte de red se espera
                .setLoadControl(musicLoadControl(app)) // 3 minutos por adelantado
                .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .build()
                .also { p ->
                    instance = p
                    p.addListener(OfflineGuard(app, p))
                    MusicCuts.attach(app, p) // anota cada corte en el «Registro de fallas»
                    p.addListener(EndlessShuffle(app, p))
                    KaraokeMode.attach(app, p) // micrófono de la letra: música sin voz + voz aparte
                    LastQueue.watch(app, p) // para seguir con play en los audífonos aunque se cierre la app
                    CloudQueue.watch(app, p) // «Seguir donde ibas» en otro aparato (la fila se guarda en el servidor)
                    p.addListener(Autoplay(app, p)) // al acabarse la fila, música parecida
                    p.addListener(SoundListener(app, p)) // ecualizador y "al terminar la canción"
                    Crossfade.attach(app, p)
                    Locutor.attach(app, p) // el locutor presenta la siguiente canción (si la persona lo encendió)
                    p.addListener(Jam.listener) // Escuchar juntos: cuando la persona adelanta o atrasa la canción
                    Widgets.watch(app, p) // widget «Reproduciendo» de la pantalla de inicio
                    Listen.attach(app, p) // podcasts y audiolibros: velocidad, seguir donde quedó y guardar el avance
                    p.volume = Loudness.factor(app, p.currentMediaItem?.mediaId) // volumen parejo y volumen de TicoVibes (lo puede cambiar otro aparato)
                    p.addListener(Aparatos.Listener(app)) // grupos de varios cuartos: avisar al terminar la canción
                    EqOutputs.start(app) // ecualizador por audífono o parlante
                }
        }

        /**
         * Reproductor aparte para el final de la canción durante el crossfade. No pide el foco de audio
         * (si no, pausaría al principal) y lleva el mismo ecualizador.
         */
        fun newTailPlayer(context: Context): ExoPlayer {
            val app = context.applicationContext
            val factory = http ?: DefaultHttpDataSource.Factory().setUserAgent("TicoVibes-Android").also { http = it }
            refreshAuth(app)
            return ExoPlayer.Builder(app)
                .setMediaSourceFactory(DefaultMediaSourceFactory(androidx.media3.datasource.DefaultDataSource.Factory(app, factory)))
                .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), false)
                .build()
                .also { t -> Eq.attach(app, t.audioSessionId) }
        }

        /** Al cambiar de usuario cambia el token: se actualiza antes de cada lista nueva. */
        fun refreshAuth(context: Context) {
            http?.setDefaultRequestProperties(Prefs(context.applicationContext).api().headers)
        }

        fun pause() { instance?.pause() }

        @Volatile private var appCtx: Context? = null
        /** Volumen de TicoVibes guardado (0 a 1). */
        fun appVolume(): Float = appCtx?.let { SoundPrefs.volume(it) } ?: 1f

        /**
         * Aleatorio "sin fin" de Mi biblioteca (como en el iPhone): al acabarse la fila se mezcla otra tanda
         * de la misma música y sigue sonando. null = la fila termina normal.
         */
        @Volatile var endlessPool: List<cr.ticovibes.app.data.MediaItem>? = null

        /** "Reproducir después": la canción va justo después de la que suena. */
        fun playNext(context: Context, item: cr.ticovibes.app.data.MediaItem) = enqueue(context, item, next = true)

        /** "Agregar a la cola": la canción va al final de la fila. */
        fun addToQueue(context: Context, item: cr.ticovibes.app.data.MediaItem) = enqueue(context, item, next = false)

        /** Varias canciones (álbum, playlist) justo después de la que suena, en su orden. */
        fun playNext(context: Context, items: List<cr.ticovibes.app.data.MediaItem>) = enqueueAll(context, items, next = true)

        /** "Reproducir al final": varias canciones al final de la fila. */
        fun addToQueue(context: Context, items: List<cr.ticovibes.app.data.MediaItem>) = enqueueAll(context, items, next = false)

        private fun enqueueAll(context: Context, items: List<cr.ticovibes.app.data.MediaItem>, next: Boolean) {
            if (items.isEmpty()) return
            val p = instance
            val radio = p?.currentMediaItem?.mediaMetadata?.extras?.getBoolean("radio") == true || Listen.isListen(p?.currentMediaItem)
            if (p == null || p.mediaItemCount == 0 || radio) {
                context.startActivity(PlayerActivity.intent(context, items, 0, false).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                return
            }
            val list = items.map { PlayerActivity.musicItem(context, it) }
            if (next) p.addMediaItems(p.currentMediaItemIndex + 1, list) else p.addMediaItems(list)
        }

        private fun enqueue(context: Context, item: cr.ticovibes.app.data.MediaItem, next: Boolean) {
            val p = instance
            val radio = p?.currentMediaItem?.mediaMetadata?.extras?.getBoolean("radio") == true || Listen.isListen(p?.currentMediaItem)
            if (p == null || p.mediaItemCount == 0 || radio) {
                // No suena nada (o suena la radio): la canción empieza a sonar sola.
                context.startActivity(PlayerActivity.intent(context, listOf(item), 0, false).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                return
            }
            val m = PlayerActivity.musicItem(context, item)
            if (next) p.addMediaItem(p.currentMediaItemIndex + 1, m) else p.addMediaItem(m)
        }
    }
}

/** Mantiene sonando el Aleatorio de Mi biblioteca y recuerda lo escuchado para no repetir siempre lo mismo. */
@OptIn(UnstableApi::class)
private class EndlessShuffle(private val app: Context, private val p: ExoPlayer) : Player.Listener {
    override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
        if (mediaItem == null || mediaItem.mediaMetadata.extras?.getBoolean("radio") == true || Listen.isListen(mediaItem)) return
        ShuffleHistory.heard(app, mediaItem.mediaId)
        val pool = MusicService.endlessPool ?: return
        val idx = p.currentMediaItemIndex
        if (pool.size < 2 || idx < p.mediaItemCount - 2) return
        // Otra tanda mezclada al final (lo menos escuchado primero), sin repetir la que acaba de sonar.
        val batch = ShuffleHistory.order(app, pool).toMutableList()
        if (batch.first().id == mediaItem.mediaId) batch.add(batch.removeAt(0))
        p.addMediaItems(batch.map { PlayerActivity.musicItem(app, it) })
        // Se quita lo ya sonado de atrás para que la fila no crezca sin límite.
        val drop = idx - 50
        if (drop > 0) p.removeMediaItems(0, drop)
    }
}

/**
 * Recuerda qué canciones sonaron hace poco en este aparato, para que cada Aleatorio empiece por
 * lo que no se ha escuchado últimamente y no salgan siempre las mismas (igual que en el iPhone).
 */
object ShuffleHistory {
    private const val LIMIT = 2000
    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences("shuffle", Context.MODE_PRIVATE)
    private fun recent(ctx: Context): List<String> = prefs(ctx).getString("recent", "").orEmpty().split('\n').filter { it.isNotEmpty() }

    /** Lo nunca o hace mucho escuchado va primero (mezclado); lo reciente al final, también mezclado. */
    fun order(ctx: Context, items: List<cr.ticovibes.app.data.MediaItem>): List<cr.ticovibes.app.data.MediaItem> {
        val rank = recent(ctx).withIndex().associate { it.value to it.index } // 0 = lo más viejo
        if (rank.isEmpty()) return items.shuffled()
        val fresh = items.filter { it.id !in rank }.shuffled()
        val heard = items.filter { it.id in rank }.sortedBy { rank[it.id] }
        val half = heard.size / 2
        return fresh + heard.subList(0, half).shuffled() + heard.subList(half, heard.size).shuffled()
    }

    @Synchronized fun heard(ctx: Context, id: String) {
        val list = recent(ctx).filter { it != id } + id
        prefs(ctx).edit().putString("recent", list.takeLast(LIMIT).joinToString("\n")).apply()
    }
}

/**
 * Lo que el reproductor hace cuando algo falla:
 * - Sin cobertura: la música descargada siempre se toca desde el aparato. Si la canción que suena viene
 *   del servidor y se corta la red, se salta a la siguiente descargada de la fila (antes todo se detenía,
 *   aunque el resto del álbum estuviera descargado). Si la que suena ya se descargó, sigue desde el archivo.
 * - El aparato no logra tocar el original (Atmos, TrueHD…): prueba la copia estéreo.
 * - La radio corta la señal: se vuelve a sintonizar (hasta 3 veces seguidas).
 */
@OptIn(UnstableApi::class)
private class OfflineGuard(private val app: Context, private val p: ExoPlayer) : Player.Listener {
    private val main = Handler(Looper.getMainLooper())
    private var radioRetries = 0
    /** Hubo un corte de red hace poco: mientras tanto se prefiere lo descargado aunque el aparato diga que hay red. */
    private var troubleUntil = 0L
    private val stallCheck = Runnable { onStalled() }
    /** Desde cuándo está cargando la canción que suena. */
    private var stalledAt = 0L

    private fun uriOf(item: androidx.media3.common.MediaItem?) = item?.localConfiguration?.uri?.toString().orEmpty()
    private fun isRadio(item: androidx.media3.common.MediaItem?) = "/radio/" in uriOf(item) || Listen.isListen(item)
    private fun isLocal(item: androidx.media3.common.MediaItem?) = uriOf(item).startsWith("file:")

    /** Hay red y no se acaba de ver un corte. */
    private fun online(): Boolean = System.currentTimeMillis() >= troubleUntil && hasNetwork()

    private fun hasNetwork(): Boolean {
        val cm = app.getSystemService(ConnectivityManager::class.java) ?: return true
        val caps = cm.getNetworkCapabilities(cm.activeNetwork ?: return false) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    /** El archivo descargado de esa canción, si ya está en el aparato. */
    private fun localUri(item: androidx.media3.common.MediaItem): Uri? {
        if (isLocal(item)) return item.localConfiguration?.uri
        Downloads.init(app)
        return Downloads.localFile(item.mediaId)?.let { Uri.fromFile(it) }
    }

    /** Cambia la canción `idx` al archivo descargado (si lo hay). */
    private fun useLocal(idx: Int): Boolean {
        val item = p.getMediaItemAt(idx)
        if (isLocal(item) || isRadio(item)) return isLocal(item)
        val uri = localUri(item) ?: return false
        p.replaceMediaItem(idx, item.buildUpon().setUri(uri).build())
        return true
    }

    /** La siguiente canción de la fila que se puede oír sin red (vuelve al principio si está en Repetir todo). */
    private fun nextLocal(from: Int): Int? {
        val n = p.mediaItemCount
        val order = if (p.repeatMode == Player.REPEAT_MODE_ALL) (1 until n).map { (from + it) % n } else (from + 1 until n).toList()
        return order.firstOrNull { useLocal(it) }
    }

    /** Sigue con lo descargado: la misma canción si ya está en el aparato, si no la siguiente descargada. */
    private fun continueOffline(keepPosition: Boolean): Boolean {
        val idx = p.currentMediaItemIndex
        if (idx < 0 || idx >= p.mediaItemCount) return false
        val pos = p.currentPosition
        // En Escuchar juntos no se cambia de canción por un corte de red (se la cambiaría a todos).
        val target = if (useLocal(idx)) idx else if (Jam.code != null) return false else nextLocal(idx) ?: return false
        p.seekTo(target, if (target == idx && keepPosition) pos else 0L)
        p.prepare()
        p.play()
        return true
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (isPlaying) { radioRetries = 0; failedInARow = 0; main.removeCallbacks(stallCheck) }
    }

    /** Canciones seguidas que no se pudieron tocar: se saltan, pero si fallan muchas se detiene. */
    private var failedInARow = 0

    /** Canción que no se puede abrir (archivo dañado, formato que el aparato no lee): se salta a la siguiente. */
    private fun skipFailed() {
        failedInARow++
        if (failedInARow > 5 || !p.hasNextMediaItem()) { failedInARow = 0; return }
        p.seekToNextMediaItem()
        p.prepare()
        p.play()
    }

    /** Al pasar a otra canción: si ya está descargada se toca del archivo; sin red se salta lo que no lo está. */
    override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
        if (mediaItem == null || isRadio(mediaItem) || isLocal(mediaItem)) return
        // Karaoke (música sin voz del servidor): con red se queda así; lo maneja KaraokeMode.
        if ("/karaoke/" in uriOf(p.currentMediaItem) && online()) return
        val idx = p.currentMediaItemIndex
        val at = p.currentPosition
        if (useLocal(idx)) { p.seekTo(idx, at); p.prepare(); return }
        if (!online() && Jam.code == null) nextLocal(idx)?.let { p.seekTo(it, 0L); p.prepare(); p.play() }
    }

    /**
     * Se quedó cargando una canción del servidor: sin red, a los 8 s sigue con lo descargado; con red pero sin que
     * el servidor conteste, a los 20 s (igual que el iPhone). Si no hay nada descargado, se queda cargando y
     * MusicLoadErrors la continúa sola cuando vuelva la red.
     */
    override fun onPlaybackStateChanged(state: Int) {
        main.removeCallbacks(stallCheck)
        if (state == Player.STATE_BUFFERING && p.playWhenReady && !isLocal(p.currentMediaItem) && !isRadio(p.currentMediaItem)) {
            stalledAt = System.currentTimeMillis()
            main.postDelayed(stallCheck, 8000)
        }
    }

    /** Se había rendido (10 minutos sin red) y la persona le da play: se vuelve a intentar donde iba. */
    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (playWhenReady && p.playbackState == Player.STATE_IDLE && p.playerError != null && p.mediaItemCount > 0) p.prepare()
    }

    private fun onStalled() {
        if (p.playbackState != Player.STATE_BUFFERING || !p.playWhenReady) return
        val down = !hasNetwork() || (MusicCuts.failingNow() && System.currentTimeMillis() - stalledAt >= 20_000)
        if (!down) { main.postDelayed(stallCheck, 4000); return } // hay red, solo está lenta: se espera
        troubleUntil = System.currentTimeMillis() + 60_000
        if (!continueOffline(keepPosition = true)) main.postDelayed(stallCheck, 8000)
    }

    override fun onPlayerError(error: PlaybackException) {
        val idx = p.currentMediaItemIndex
        val item = p.currentMediaItem ?: return
        val uri = uriOf(item)
        if (uri.isEmpty()) return
        if (isRadio(item)) {
            if (radioRetries++ < 3) main.postDelayed({ p.prepare(); p.play() }, 2000L * radioRetries)
            return
        }
        if ("/karaoke/" in uri) return // KaraokeMode vuelve a la canción normal
        // Aquí solo llega lo que MusicLoadErrors no pudo esperar: 10 minutos sin red, sesión vencida o canción dañada.
        val status = MusicNet.statusOf(error)
        val kind = MusicNet.kind(status)
        val ioError = error.errorCode in 2000..2999
        if (!isLocal(item) && ((ioError && kind != MusicNet.Kind.BROKEN) || !hasNetwork())) {
            if (kind == MusicNet.Kind.NETWORK) troubleUntil = System.currentTimeMillis() + 60_000
            if (continueOffline(keepPosition = true)) return
            if (Jam.code != null) main.postDelayed({ if (p.playbackState == Player.STATE_IDLE) p.prepare() }, 3000)
            return // se queda en pausa donde iba; con play se vuelve a intentar
        }
        if ("stereo=1" in uri || "/stream/" !in uri) { skipFailed(); return }
        val stereo = uri.substringBefore('?') + "?stereo=1"
        p.replaceMediaItem(idx, item.buildUpon().setUri(stereo).build())
        p.seekTo(idx, 0)
        p.prepare()
        p.play()
    }
}
