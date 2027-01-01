package cr.ticovibes.app

import cr.ticovibes.app.data.item
import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.app.UiModeManager
import android.content.res.Configuration
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageButton
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import androidx.activity.compose.setContent
import cr.ticovibes.app.ui.NowPlaying
import cr.ticovibes.app.ui.TicoTheme
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.ui.PlayerView
import cr.ticovibes.app.data.Prefs
import org.json.JSONArray
import java.util.concurrent.Executors
import kotlin.math.abs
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
    private var view: PlayerView? = null
    private var session: MediaSession? = null
    /** La fila de lo que se ve. Se puede cambiar la versión (4K, doblada…) de uno sin perder el minuto. */
    private lateinit var queue: MutableList<QueueEntry>
    private val handler = Handler(Looper.getMainLooper())
    private val fellBack = mutableSetOf<String>()
    /** Calidad del video: "original" o 1080/720/480 (convertida en el servidor por HLS, se puede adelantar). */
    private var quality = "original"
    private var qualityButton: android.widget.TextView? = null
    /** Botón 👥 Ver juntos en el menú de pausa (al lado de Calidad); muestra el código cuando hay sesión. */
    private var togetherButton: android.widget.TextView? = null
    /** Omitir intro, siguiente episodio, miniaturas, idiomas (VideoExtras.kt). */
    private var extras: VideoExtras? = null
    /** Lo que pasó antes, reparto al pausar y ajustar subtítulos (IaPlayer.kt). */
    /** Extras con IA: capítulos, «¿Qué ha pasado?», quién sale y versión mejorada (IaServicios.kt). */
    private var ia: IaPlayer? = null
    private var iaX: IaExtrasPlayer? = null
    private var isTvDevice = false
    /** Realce de diálogos y volumen parejo: el server rearma el audio (HLS con ?voz=1). */
    private var voz = false
    /** Canal propio 24/7 que se está viendo: al terminar el programa sigue con el que toca. */
    private var canalId: String? = null
    /** Escena que se está marcando: segundo de inicio (null = no se marca). */
    private var sceneStart: Double? = null
    private var sceneView: android.widget.TextView? = null

    /** Lo mínimo de cada archivo que el reproductor necesita. */
    data class QueueEntry(
        val id: String,
        val title: String,
        val subtitle: String,
        val needsTranscode: Boolean,
        val audio: Boolean,
        val subs: List<Pair<String?, String>> = emptyList(), // (idioma, nombre)
        val audioCodec: String? = null,
        val atmos: Boolean = false,
        val intro: Pair<Double, Double>? = null,
        val credits: Double? = null,
        val audioTracks: List<cr.ticovibes.app.data.AudioTrack> = emptyList(),
        val audioLang: String? = null,
        val forcedSubs: Set<Int> = emptySet(),
        val isEpisode: Boolean = false,
        /** Versiones del mismo título (4K, 1080p, doblada…) y el nombre de esta; comparten un solo progreso. */
        val versions: List<QueueEntry> = emptyList(),
        val versionLabel: String? = null,
        /** Dónde se recuerda la versión elegida (por película o por serie). */
        val versionKey: String? = null,
        /** Capítulos con nombre, para verlos al adelantar. */
        val chapters: List<cr.ticovibes.app.data.Chapter> = emptyList(),
    ) {
        /** Ids de todas las versiones (o solo este). */
        val group: List<String> get() = versions.map { it.id }.ifEmpty { listOf(id) }
    }

    private val io = Executors.newSingleThreadExecutor()

    private val saver = object : Runnable {
        override fun run() {
            savePosition()
            if (::player.isInitialized && !musicMode) {
                val dur = player.duration
                lastNearEnd = dur != C.TIME_UNSET && dur > 0 && player.currentPosition > dur * 0.9
            }
            handler.postDelayed(this, 10_000)
        }
    }

    // Actualización del servidor sin cortar: mientras se ve un video del servidor, se le pregunta cada 5 s si se
    // va a actualizar (/api/ping). Si sí, se pausa y se suelta el video; cuando vuelve, sigue solo en el mismo punto.
    // Igual que en el iPhone y la web.
    private var updating = false
    private var checking = false
    private var resumeIdx = 0
    private var resumeMs = 0L
    private var updatingView: View? = null

    private val watcher = object : Runnable {
        override fun run() {
            handler.postDelayed(this, if (updating) 3_000 else 5_000)
            if (musicMode || !::player.isInitialized || checking) return
            if (!updating) {
                if (!player.isPlaying) return
                val id = player.currentMediaItem?.mediaId ?: return
                if (Downloads.localFile(id) != null) return // descargado: no depende del servidor
            }
            checking = true
            val api = prefs.api()
            runCatching {
                io.execute {
                    val m = api.maintenanceBlocking()
                    handler.post {
                        checking = false
                        if (isFinishing || isDestroyed) return@post
                        if (updating) { if (m == false) resumeAfterUpdate() }
                        else if (m == true && player.isPlaying) pauseForUpdate()
                    }
                }
            }.onFailure { checking = false }
        }
    }

    private fun pauseForUpdate() {
        savePosition()
        resumeIdx = player.currentMediaItemIndex
        val e = queue.getOrNull(resumeIdx)
        // En la versión convertida con ?t= la posición es relativa a donde empezó.
        resumeMs = if (e != null && e.id in fellBack) player.currentPosition + fallbackStart * 1000 else player.currentPosition
        updating = true
        player.pause()
        player.stop() // suelta la conexión para que el servidor pueda reiniciar
        view?.hideController()
        updatingView?.visibility = View.VISIBLE
    }

    private fun resumeAfterUpdate() {
        updating = false
        updatingView?.visibility = View.GONE
        val e = queue.getOrNull(resumeIdx)
        if (e != null && e.id in fellBack) {
            val sec = resumeMs / 1000
            fallbackStart = sec
            player.replaceMediaItem(resumeIdx, mediaItemFor(e, direct = false, startSeconds = sec))
            player.seekTo(resumeIdx, C.TIME_UNSET)
        } else {
            player.seekTo(resumeIdx, resumeMs)
        }
        player.prepare()
        player.play()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        prefs = Prefs(this)
        Downloads.init(this)
        cr.ticovibes.app.ui.Device.isTv = (getSystemService(Context.UI_MODE_SERVICE) as UiModeManager).currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
            packageManager.hasSystemFeature("amazon.hardware.fire_tv")
        cr.ticovibes.app.ui.Themes.current = cr.ticovibes.app.ui.Themes.byId(prefs.theme)
        queue = parseQueue(intent.getStringExtra(EXTRA_QUEUE) ?: "[]").toMutableList()

        // Volver a "Reproduciendo" desde la notificación o el mini reproductor.
        if (intent.getBooleanExtra(EXTRA_ATTACH, false)) {
            val p = MusicService.instance
            if (p == null || p.mediaItemCount == 0) { finish(); return }
            showMusic(p); return
        }
        if (queue.isEmpty()) { finish(); return }
        if (queue.all { it.audio }) { startMusic(); return }
        val start = intent.getIntExtra(EXTRA_INDEX, 0).coerceIn(queue.indices)
        val resume = intent.getBooleanExtra(EXTRA_RESUME, true)
        canalId = intent.getStringExtra(EXTRA_CANAL)
        voz = prefs.videoPrefs.dialogBoost
        // Modo cine: antes de una película (desde el principio) pasan tráilers de otras películas de la biblioteca.
        val first = queue[start]
        if (!intent.getBooleanExtra(EXTRA_NO_CINE, false) && prefs.videoPrefs.cinema && !first.isEpisode && !first.audio && canalId == null &&
            intent.getLongExtra(EXTRA_START_SECONDS, 0L) == 0L && (!resume || prefs.position(first.id) < 60_000) &&
            Downloads.localFile(first.id) == null && !cr.ticovibes.app.data.Route.away) {
            startActivity(CineActivity.intent(this, intent))
            finish()
            return
        }
        MusicService.pause() // un video pausa la música
        val api = prefs.api()

        val http = DefaultHttpDataSource.Factory()
            .setUserAgent("TicoVibes-Android")
            .setAllowCrossProtocolRedirects(true)
            .setDefaultRequestProperties(api.headers)
        player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(androidx.media3.datasource.DefaultDataSource.Factory(this, http))) // también archivos descargados
            .setSeekBackIncrementMs(10_000)
            .setSeekForwardIncrementMs(10_000)
            .setHandleAudioBecomingNoisy(true)
            .build()

        quality = cr.ticovibes.app.ui.capQuality(prefs.playQuality, prefs.maxQuality)
        view = PlayerView(this).apply {
            player = this@PlayerActivity.player
            keepScreenOn = true
            setShowNextButton(queue.size > 1)
            setShowPreviousButton(queue.size > 1)
            setShowSubtitleButton(true)
            defaultArtwork = ContextCompat.getDrawable(this@PlayerActivity, R.drawable.player_art)
            controllerShowTimeoutMs = 4000
        }
        // Botón "Calidad" arriba a la derecha (en el Fire TV también abre con el botón ☰ del control).
        val density = resources.displayMetrics.density
        qualityButton = android.widget.TextView(this).apply {
            textSize = 16f
            setTextColor(android.graphics.Color.WHITE)
            setPadding((14 * density).toInt(), (8 * density).toInt(), (14 * density).toInt(), (8 * density).toInt())
            background = android.graphics.drawable.GradientDrawable().apply {
                setColor(0xAA000000.toInt()); cornerRadius = 6 * density
                setStroke((1 * density).toInt(), 0x66FFFFFF)
            }
            isFocusable = true
            isClickable = true
            setOnClickListener { showOptions() }
            setOnFocusChangeListener { v, f -> markTopButton(v as android.widget.TextView, f) }
        }
        updateQualityButton()
        togetherButton = android.widget.TextView(this).apply {
            textSize = 16f
            setTextColor(android.graphics.Color.WHITE)
            setPadding((14 * density).toInt(), (8 * density).toInt(), (14 * density).toInt(), (8 * density).toInt())
            background = android.graphics.drawable.GradientDrawable().apply {
                setColor(0xAA000000.toInt()); cornerRadius = 6 * density
                setStroke((1 * density).toInt(), 0x66FFFFFF)
            }
            contentDescription = "Ver juntos"
            isFocusable = true
            isClickable = true
            setOnClickListener { showVerJuntos() }
            setOnFocusChangeListener { v, f -> markTopButton(v as android.widget.TextView, f) }
        }
        updateTogetherButton()
        // Botón X para salir del video y volver a los menús (en celular y tablet).
        // En Fire TV / Android TV no hace falta: se sale con el botón Atrás del control.
        val isTv = (getSystemService(Context.UI_MODE_SERVICE) as UiModeManager).currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
            packageManager.hasSystemFeature("amazon.hardware.fire_tv")
        val close = if (isTv) null else ImageButton(this).apply {
            setImageResource(R.drawable.ic_close)
            setBackgroundResource(R.drawable.bg_close)
            contentDescription = "Cerrar"
            val pad = (10 * density).toInt()
            setPadding(pad, pad, pad, pad)
            setOnClickListener { savePosition(); finish() }
        }
        view!!.setControllerVisibilityListener(PlayerView.ControllerVisibilityListener { vis ->
            val shown = if (vis == View.VISIBLE) View.VISIBLE else View.GONE
            qualityButton?.visibility = shown
            togetherButton?.visibility = shown
            close?.visibility = shown
            if (vis == View.VISIBLE) updateTogetherButton()
        })
        val root = FrameLayout(this).apply {
            addView(view)
            // Arriba a la derecha: 👥 Ver juntos y ☰ Calidad, uno al lado del otro.
            val topRow = android.widget.LinearLayout(this@PlayerActivity).apply {
                orientation = android.widget.LinearLayout.HORIZONTAL
                addView(togetherButton, android.widget.LinearLayout.LayoutParams(
                    android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { marginEnd = (12 * density).toInt() })
                addView(qualityButton)
            }
            addView(topRow, FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END,
            ).apply { val m = (20 * density).toInt(); setMargins(m, m, m, m) })
            if (close != null) {
                val size = (44 * density).toInt()
                addView(close, FrameLayout.LayoutParams(size, size, Gravity.TOP or Gravity.START).apply {
                    val m = (16 * density).toInt(); setMargins(m, m, m, m)
                })
            }
        }
        // Aviso mientras el servidor se actualiza (el video sigue solo cuando vuelve).
        updatingView = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            val pad = (24 * density).toInt()
            setPadding(pad, pad, pad, pad)
            background = android.graphics.drawable.GradientDrawable().apply { setColor(0xB3000000.toInt()); cornerRadius = 14 * density }
            addView(android.widget.ProgressBar(this@PlayerActivity))
            addView(android.widget.TextView(this@PlayerActivity).apply {
                text = "TicoVibes se está actualizando"
                textSize = 18f
                setTypeface(typeface, android.graphics.Typeface.BOLD)
                setTextColor(android.graphics.Color.WHITE)
                gravity = Gravity.CENTER
                setPadding(0, (10 * density).toInt(), 0, (4 * density).toInt())
            })
            addView(android.widget.TextView(this@PlayerActivity).apply {
                text = "Sigue solo en un momento, donde quedaste."
                textSize = 14f
                setTextColor(0xCCFFFFFF.toInt())
                gravity = Gravity.CENTER
            })
            visibility = View.GONE
        }
        root.addView(updatingView, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
        ))
        // Mientras se marca una escena: «● Escena 0:12 de 1:00» abajo a la izquierda.
        sceneView = android.widget.TextView(this).apply {
            textSize = 16f
            setTextColor(android.graphics.Color.WHITE)
            val pad = (10 * density).toInt()
            setPadding(pad, pad / 2, pad, pad / 2)
            background = android.graphics.drawable.GradientDrawable().apply { setColor(0xCCB00020.toInt()); cornerRadius = 4 * density }
            visibility = View.GONE
        }
        root.addView(sceneView, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START,
        ).apply { val m = (24 * density).toInt(); setMargins(m, m, m, (110 * density).toInt()) })
        setContentView(root)
        isTvDevice = isTv
        extras = VideoExtras(this, player, view!!, root, queue, prefs, isTv).also { it.attach() }
        ia = IaPlayer(this, player, root, queue, prefs) { label -> reloadSubtitles(label) }.also { it.attach() }
        iaX = IaExtrasPlayer(this, player, view!!, root, prefs) { if (quality != "mejorada") setQuality("mejorada") }.also { it.attach() }
        // Android 12 o más nuevo: entra solo a imagen en imagen al salir mientras se ve algo.
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (canPip() && Build.VERSION.SDK_INT >= 31) runCatching { setPictureInPictureParams(pipParams()) }
            }

            // Pausa o sigue (lo que pidió la persona, no lo que tarda en cargar): avisa al servidor
            // para las señales de la casa inteligente (luces, etc.).
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (player.playbackState != Player.STATE_ENDED) savePosition(paused = !playWhenReady)
            }
        })

        val startSeconds = intent.getLongExtra(EXTRA_START_SECONDS, 0L)
        val startMs = when {
            startSeconds > 0 -> startSeconds * 1000
            resume -> prefs.position(queue[start].id)
            else -> 0L
        }
        player.setMediaItems(queue.map { mediaItemFor(it, direct = true) }, start, startMs)
        player.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                // Descargas inteligentes: el episodio anterior se vio completo (o casi): se borra y baja el siguiente.
                lastItemId?.let { prev -> if (prev != mediaItem?.mediaId && lastNearEnd) Downloads.episodeFinished(this@PlayerActivity, prev) }
                lastItemId = mediaItem?.mediaId
                lastNearEnd = false
                // Al pasar al siguiente episodio, retomar donde quedó si lo había empezado.
                val id = mediaItem?.mediaId ?: return
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) {
                    val p = prefs.position(id)
                    if (p > 0) player.seekTo(p)
                }
            }

            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) {
                    savePosition()
                    player.currentMediaItem?.mediaId?.let { Downloads.episodeFinished(this@PlayerActivity, it) }
                    val canal = canalId
                    if (canal != null) { nextOnChannel(canal); return }
                    finish()
                }
            }

            override fun onPlayerError(error: PlaybackException) = handleError(error)
        })
        session = MediaSession.Builder(this, player).build()
        RemoteControl.player = player
        RemoteControl.playerActivity = this
        player.prepare()
        player.playWhenReady = true
        lastItemId = player.currentMediaItem?.mediaId
        // ¿Se está viendo con otras personas? Se pone igual que ellas.
        VerJuntos.attach(this)
    }

    // ---------- Descargas inteligentes ----------
    private var lastItemId: String? = null
    /** El episodio que suena ya pasó del 90 % (al cambiar al siguiente cuenta como visto). */
    private var lastNearEnd = false

    // ---------- Ver juntos (VerJuntos.kt) ----------
    private var jamSwitching = false
    fun jamItemId(): String? = if (::player.isInitialized && !musicMode) player.currentMediaItem?.mediaId else null
    /** Segundo real de la película (en la versión convertida al vuelo se suma donde empezó). */
    fun jamPosition(): Double {
        if (!::player.isInitialized) return 0.0
        val id = player.currentMediaItem?.mediaId
        return player.currentPosition / 1000.0 + if (id != null && id in fellBack) fallbackStart.toDouble() else 0.0
    }
    fun jamPlaying(): Boolean = ::player.isInitialized && player.playWhenReady
    /** Ver juntos: corre un poquito más rápido o más lento (1,05 / 0,95) para alcanzar a los demás sin brincar. */
    fun jamRate(rate: Float) {
        if (::player.isInitialized && abs(player.playbackParameters.speed - rate) > 0.001f) player.playbackParameters = PlaybackParameters(rate)
    }
    /** La velocidad que de verdad lleva (con el sonido directo a una barra no se puede cambiar y se queda en 1). */
    fun jamRateNow(): Float = if (::player.isInitialized) player.playbackParameters.speed else 1f
    /** ¿El id de la sesión es lo que suena aquí? Cuenta cualquier versión del mismo título (4K, 1080p, doblada…). */
    fun jamSameTitle(id: String?): Boolean {
        if (id == null || !::player.isInitialized) return false
        val e = queue.getOrNull(player.currentMediaItemIndex) ?: return false
        return e.id == id || id in e.group
    }
    /** Todavía no está corriendo de verdad (cargando, detenido por un error o terminado): no se compara ni se manda su segundo. */
    fun jamBuffering(): Boolean = !::player.isInitialized || updating || player.playbackState != Player.STATE_READY

    /** Lo que manda Ver juntos. Devuelve false si ese video no está en la fila (hay que abrirlo de nuevo). */
    fun follow(id: String, seconds: Double, playing: Boolean): Boolean {
        if (!::player.isInitialized || musicMode || updating) return false
        // Si la otra persona ve otra versión del mismo título, aquí sigue con la propia.
        val idx = queue.indexOfFirst { it.id == id || id in it.group }
        if (idx < 0) return false
        if (player.currentMediaItemIndex != idx) player.seekTo(idx, (seconds * 1000).toLong())
        else if (abs(jamPosition() - seconds) > 2) seekAbsolute(seconds)
        player.playWhenReady = playing
        updateTogetherButton()
        return true
    }

    private fun seekAbsolute(seconds: Double) {
        val idx = player.currentMediaItemIndex
        val e = queue.getOrNull(idx) ?: return
        if (e.id in fellBack) {
            val sec = seconds.toLong()
            fallbackStart = sec
            player.replaceMediaItem(idx, mediaItemFor(e, direct = false, startSeconds = sec))
            player.seekTo(idx, C.TIME_UNSET)
            player.prepare()
        } else player.seekTo((seconds * 1000).toLong())
    }

    /** Ver juntos cambió a otra película: se cierra esta pantalla sin salir de la sesión. */
    fun finishForJam() { jamSwitching = true; savePosition(); finish() }

    /** Botones de arriba (Ver juntos y Calidad): el seleccionado con el control se pone blanco con letras oscuras. */
    private fun markTopButton(b: android.widget.TextView, focused: Boolean) {
        val d = resources.displayMetrics.density
        (b.background as? android.graphics.drawable.GradientDrawable)?.apply {
            setColor(if (focused) android.graphics.Color.WHITE else 0xAA000000.toInt())
            setStroke((1 * d).toInt(), if (focused) android.graphics.Color.WHITE else 0x66FFFFFF)
        }
        b.setTextColor(if (focused) 0xFF111111.toInt() else android.graphics.Color.WHITE)
    }

    fun updateTogetherButton() {
        val c = VerJuntos.code
        togetherButton?.text = if (c != null) "👥  Ver juntos · $c" else "👥  Ver juntos"
    }

    private var togetherDialog: android.app.AlertDialog? = null

    /** 👥 Ver juntos: empezar (y mostrar el código grande), ver quién está o salir. */
    private fun showVerJuntos() {
        if (musicMode || !::player.isInitialized) return
        togetherDialog?.dismiss()
        val s = VerJuntos.state
        val b = android.app.AlertDialog.Builder(this).setTitle("Ver juntos")
        if (s == null) {
            b.setMessage("Vean la misma película o serie al mismo tiempo, cada quien en su pantalla. Al tocar Empezar sale un código de 4 números: la otra persona abre TV → Ver juntos y lo escribe.")
                .setPositiveButton("Empezar") { _, _ -> startVerJuntos() }
                .setNegativeButton("Cerrar", null)
        } else {
            val code = android.widget.TextView(this).apply {
                val d = resources.displayMetrics.density
                val dr = VerJuntos.drift
                val sync = when {
                    dr == null -> ""
                    abs(dr) < 0.3 -> "\n\nEn sincronía con los demás."
                    else -> "\n\nEste aparato va ${"%.1f".format(abs(dr)).replace('.', ',')} s ${if (dr > 0) "adelante" else "atrás"}; se está acomodando solo."
                }
                text = "Código\n${s.code}\n\nLa otra persona abre TV → Ver juntos y escribe este código.\n\nViendo: ${s.members.joinToString(", ") { it.name }}$sync\n\nCualquiera puede pausar o adelantar; a los demás les pasa igual."
                gravity = Gravity.CENTER
                textSize = 16f
                setPadding((24 * d).toInt(), (16 * d).toInt(), (24 * d).toInt(), 0)
                // El código en grande para dictarlo o leerlo desde el sillón.
                val sp = android.text.SpannableString(text)
                val i = text.indexOf(s.code)
                sp.setSpan(android.text.style.RelativeSizeSpan(3f), i, i + s.code.length, 0)
                sp.setSpan(android.text.style.StyleSpan(android.graphics.Typeface.BOLD), i, i + s.code.length, 0)
                setText(sp)
            }
            b.setView(code)
                .setPositiveButton("Listo", null)
                .setNeutralButton("Sincronizar ahora") { _, _ -> VerJuntos.syncNow() }
                .setNegativeButton(if (VerJuntos.isHost) "Terminar para todos" else "Salir") { _, _ -> VerJuntos.leave(all = VerJuntos.isHost); updateTogetherButton() }
        }
        togetherDialog = b.show()
    }

    /** Pide la sesión al servidor y, apenas llega, muestra el código (o por qué no se pudo). */
    private fun startVerJuntos() {
        VerJuntos.error = null
        val wait = android.app.AlertDialog.Builder(this).setTitle("Ver juntos")
            .setMessage("Creando el código…").setNegativeButton("Cancelar", null).show()
        VerJuntos.start(this)
        val began = System.currentTimeMillis()
        handler.post(object : Runnable {
            override fun run() {
                if (isFinishing || !wait.isShowing) return
                val err = VerJuntos.error
                when {
                    VerJuntos.state != null -> { wait.dismiss(); updateTogetherButton(); showVerJuntos() }
                    err != null -> wait.setMessage(err)
                    System.currentTimeMillis() - began > 20000 -> wait.setMessage("El servidor no contestó. Revise la conexión e intente de nuevo.")
                    else -> handler.postDelayed(this, 250)
                }
            }
        })
    }

    // ---------- Ver en la tele (Chromecast) ----------
    private fun showCastDialog() {
        val e = queue.getOrNull(player.currentMediaItemIndex) ?: return
        Cast.startDiscovery(this)
        val adapter = android.widget.ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, mutableListOf("Buscando Chromecast y Google TV…"))
        var routes = emptyList<androidx.mediarouter.media.MediaRouter.RouteInfo>()
        val refresh = object : Runnable {
            override fun run() {
                if (Cast.routes != routes) {
                    routes = Cast.routes
                    adapter.clear()
                    adapter.addAll(if (routes.isEmpty()) listOf("Buscando Chromecast y Google TV…") else routes.map { it.name })
                }
                handler.postDelayed(this, 1000)
            }
        }
        handler.post(refresh)
        android.app.AlertDialog.Builder(this)
            .setTitle("Ver en la tele")
            .setAdapter(adapter) { _, which ->
                val r = routes.getOrNull(which) ?: return@setAdapter
                Cast.castVideo(this, Cast.VideoToCast(e.id, e.title, e.subtitle, (jamPosition() * 1000).toLong()), r)
                player.pause()
                Toast.makeText(this, "Mandando a ${r.name}…", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("Cerrar", null)
            .setOnDismissListener { handler.removeCallbacks(refresh); Cast.stopDiscovery(this) }
            .show()
    }

    private var musicMode = false

    /** Música: usa el reproductor del servicio para que siga sonando fuera de la app. */
    private fun startMusic() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        val p = MusicService.player(this)
        MusicService.refreshAuth(this)
        val start = intent.getIntExtra(EXTRA_INDEX, 0).coerceIn(queue.indices)
        if (!intent.getBooleanExtra(EXTRA_ENDLESS, false)) MusicService.endlessPool = null
        p.setMediaItems(queue.map { mediaItemFor(it, direct = true) }, start, 0L)
        p.prepare()
        p.play()
        showMusic(p)
    }

    private fun showMusic(p: ExoPlayer) {
        musicMode = true
        player = p
        // Conectarse a la sesión (no startForegroundService): Media3 pone el servicio en primer plano
        // cuando empieza a sonar. Con startForegroundService, si el audio tarda en cargar, Android
        // cierra la app a los 5 segundos (pasaba en Fire TV).
        MusicService.connect(this)
        RemoteControl.player = p
        RemoteControl.playerActivity = this
        setContent { TicoTheme { NowPlaying(p, prefs.api()) { finish() } } }
    }

    private fun qualityLabel(q: String) = when (q) {
        "1080" -> "1080p"; "720" -> "720p"; "480" -> "480p"; "mejorada" -> "Mejorada"; else -> "Original"
    }

    private fun updateQualityButton() {
        qualityButton?.text = "☰  Calidad: ${qualityLabel(quality)}"
    }

    /** Elegir la calidad mientras se ve: sigue desde el mismo minuto. */
    private fun showQualityDialog() {
        if (musicMode || !::player.isInitialized || updating) return
        val e = queue.getOrNull(player.currentMediaItemIndex) ?: return
        if (Downloads.localFile(e.id) != null) {
            Toast.makeText(this, "Este video está descargado: se ve desde el aparato", Toast.LENGTH_SHORT).show()
            return
        }
        val options = listOf(
            "original" to "Original (la mejor, pide buen internet)",
            "1080" to "1080p (muy buena)",
            "720" to "720p (buena, para internet lento)",
            "480" to "480p (la más liviana)",
        ).filter { cr.ticovibes.app.ui.capQuality(it.first, prefs.maxQuality) == it.first } // fuera de casa puede haber un tope
            .let { if (e.id in IaExtrasPlayer.mejoradas) it + ("mejorada" to "Mejorada con IA (video viejo limpiado y agrandado)") else it }
        android.app.AlertDialog.Builder(this)
            .setTitle("Calidad del video")
            .setSingleChoiceItems(options.map { it.second }.toTypedArray(), options.indexOfFirst { it.first == quality }.coerceAtLeast(0)) { d, which ->
                d.dismiss()
                setQuality(options[which].first)
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun setQuality(asked: String) {
        val q = if (asked == "mejorada") asked else cr.ticovibes.app.ui.capQuality(asked, prefs.maxQuality)
        if (q == quality) return
        quality = q
        IaExtrasPlayer.recordarMejorada(this, q == "mejorada")
        if (q == asked && q != "mejorada") prefs.playQuality = q
        updateQualityButton()
        val idx = player.currentMediaItemIndex
        val e = queue.getOrNull(idx) ?: return
        val pos = player.currentPosition
        val wasFallback = e.id in fellBack
        fellBack.remove(e.id)
        // En la versión convertida con ?t= la posición es relativa a donde empezó; con HLS u original es real.
        val startMs = if (wasFallback) pos + fallbackStart * 1000 else pos
        // Los demás de la lista también toman la calidad nueva.
        queue.forEachIndexed { i, other -> if (i != idx && Downloads.localFile(other.id) == null && !other.audio) player.replaceMediaItem(i, mediaItemFor(other, direct = true)) }
        player.replaceMediaItem(idx, mediaItemFor(e, direct = true))
        player.seekTo(idx, startMs)
        player.prepare()
        player.play()
        Toast.makeText(this, if (q == "original") "Calidad original" else "Cambiando a ${qualityLabel(q)}…", Toast.LENGTH_SHORT).show()
    }

    private var fallbackStart = 0L
    /** Videos cuyo original falló aquí y ya se pasaron a HLS (si HLS también falla, va la conversión ?t=). */
    private val triedHls = mutableSetOf<String>()

    /** Los subtítulos se ajustaron en el server: se vuelve a cargar el video en el mismo minuto, con esa pista elegida. */
    private fun reloadSubtitles(label: String) {
        if (musicMode || !::player.isInitialized || updating) return
        val idx = player.currentMediaItemIndex
        val e = queue.getOrNull(idx) ?: return
        val pos = player.currentPosition
        val startMs = if (e.id in fellBack) pos + fallbackStart * 1000 else pos
        fellBack.remove(e.id)
        extras?.preferSubtitle(e.id, label)
        player.replaceMediaItem(idx, mediaItemFor(e, direct = true))
        player.seekTo(idx, startMs)
        player.prepare()
        player.play()
    }

    private fun mediaItemFor(e: QueueEntry, direct: Boolean, startSeconds: Long = 0): MediaItem =
        buildItem(this, prefs, e, direct, startSeconds, quality, if (e.audio) 0 else extras?.startAudio(e) ?: 0, subDelay, voz = voz && !e.audio)

    // ---------- Velocidad, retraso de subtítulos y versión ----------
    /** Retraso de los subtítulos en segundos (+ = salen después). Vale para todo lo que se ve en esta pantalla. */
    private var subDelay = 0.0
    private var speed = 1f

    private fun showSpeedDialog() {
        val options = listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f)
        val labels = options.map { if (it == 1f) "Normal" else "${it.toString().replace('.', ',')}×" }
        android.app.AlertDialog.Builder(this)
            .setTitle("Velocidad")
            .setSingleChoiceItems(labels.toTypedArray(), options.indexOf(speed).coerceAtLeast(0)) { d, which ->
                d.dismiss()
                speed = options[which]
                player.setPlaybackSpeed(speed)
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun delayLabel(s: Double) = if (s == 0.0) "Sin retraso" else (if (s > 0) "+" else "−") + (if (abs(s) % 1.0 == 0.0) "${abs(s).toInt()}" else abs(s).toString().replace('.', ',')) + " s"

    /** Retraso de los subtítulos: el servidor los corre y se vuelven a cargar desde el mismo minuto. */
    private fun showSubDelayDialog() {
        val options = (-10..10).map { it * 0.5 }
        android.app.AlertDialog.Builder(this)
            .setTitle("Retraso de los subtítulos")
            .setSingleChoiceItems(options.map { (if (it > 0) "Después " else if (it < 0) "Antes " else "") + delayLabel(it) }.toTypedArray(), options.indexOf(subDelay).coerceAtLeast(0)) { d, which ->
                d.dismiss()
                if (options[which] == subDelay) return@setSingleChoiceItems
                subDelay = options[which]
                val e = queue.getOrNull(player.currentMediaItemIndex) ?: return@setSingleChoiceItems
                reloadCurrent(e)
                Toast.makeText(this, "Subtítulos: ${delayLabel(subDelay)}", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    /** Cambiar a otra versión (4K, doblada…) desde el mismo minuto. */
    private fun showVersionDialog(e: QueueEntry) {
        android.app.AlertDialog.Builder(this)
            .setTitle("Versión")
            .setSingleChoiceItems(e.versions.map { it.versionLabel ?: it.title }.toTypedArray(), e.versions.indexOfFirst { it.id == e.id }.coerceAtLeast(0)) { d, which ->
                d.dismiss()
                val v = e.versions[which]
                if (v.id == e.id) return@setSingleChoiceItems
                e.versionKey?.let { prefs.setVersionPref(it, v.versionLabel) }
                reloadCurrent(v.copy(versions = e.versions, versionKey = e.versionKey))
                Toast.makeText(this, "Versión: ${v.versionLabel ?: v.title}", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    /** Vuelve a cargar lo que se ve (otra versión o subtítulos nuevos) desde el mismo segundo. */
    private fun reloadCurrent(newE: QueueEntry) {
        val idx = player.currentMediaItemIndex
        val old = queue.getOrNull(idx) ?: return
        val absMs = (jamPosition() * 1000).toLong()
        queue[idx] = newE
        if (old.id == newE.id && old.id in fellBack) {
            val sec = absMs / 1000
            fallbackStart = sec
            player.replaceMediaItem(idx, mediaItemFor(newE, direct = false, startSeconds = sec))
            player.seekTo(idx, C.TIME_UNSET)
        } else {
            fellBack.remove(newE.id)
            player.replaceMediaItem(idx, mediaItemFor(newE, direct = true))
            player.seekTo(idx, absMs)
        }
        player.prepare()
        player.play()
    }

    /** ☰ Opciones: calidad, idioma del audio, imagen en imagen y Chromecast (Ver juntos tiene su propio botón 👥). */
    private fun showOptions() {
        if (musicMode || !::player.isInitialized || updating) return
        val e = queue.getOrNull(player.currentMediaItemIndex) ?: return
        val local = Downloads.localFile(e.id) != null
        val actions = mutableListOf<Pair<String, () -> Unit>>()
        actions += "Calidad: ${qualityLabel(quality)}" to { showQualityDialog() }
        if (e.versions.size > 1) actions += "Versión: ${e.versionLabel ?: "Original"}" to { showVersionDialog(e) }
        if (iaX?.capitulos(e.id)?.isNotEmpty() == true) actions += "Capítulos" to { iaX?.mostrarCapitulos() }
        if (iaX?.tieneResumen(e.id) == true) actions += "¿Qué ha pasado hasta aquí?" to { iaX?.mostrarResumen() }
        if (e.audioTracks.size > 1 && !local) {
            val cur = e.audioTracks.firstOrNull { it.n == (extras?.audioPick?.get(e.id) ?: 0) }?.label ?: e.audioTracks.first().label
            actions += "Audio: $cur" to { showAudioDialog(e) }
        }
        actions += "Velocidad: ${if (speed == 1f) "Normal" else speed.toString().replace('.', ',') + "×"}" to { showSpeedDialog() }
        if (e.subs.isNotEmpty() && !local) actions += "Retraso de los subtítulos: ${delayLabel(subDelay)}" to { showSubDelayDialog() }
        if (!local) actions += (if (voz) "Realce de diálogos: encendido" else "Realce de diálogos y volumen parejo") to { toggleVoz() }
        if (!local && !cr.ticovibes.app.data.Route.away) {
            val s0 = sceneStart
            if (s0 == null) actions += "Guardar una escena (marcar el inicio)" to { startScene() }
            else {
                actions += "Terminar la escena aquí" to { finishScene() }
                actions += "Cancelar la escena" to { cancelScene() }
            }
        }
        val iaPlayer = ia
        if (iaPlayer != null && e.isEpisode && !local) actions += "Lo que pasó antes" to { iaPlayer.showBefore() }
        if (iaPlayer != null && e.subs.isNotEmpty() && !local) actions += "Ajustar subtítulos automáticamente" to { iaPlayer.adjustSubtitles() }
        if (canPip()) actions += "Imagen en imagen (ver en una ventanita)" to { enterPip() }
        Cast.init(this)
        if (Cast.available && !local) actions += "Ver en la tele (Chromecast)" to { showCastDialog() }
        android.app.AlertDialog.Builder(this)
            .setTitle("Opciones")
            .setItems(actions.map { it.first }.toTypedArray()) { d, which -> d.dismiss(); actions[which].second() }
            .setNegativeButton("Cerrar", null)
            .show()
    }

    // ---------- Realce de diálogos ----------
    /** Encender o apagar el realce: el server manda el audio con el canal de las voces más alto y el volumen parejo. */
    private fun toggleVoz() {
        voz = !voz
        val p = prefs.videoPrefs.copy(dialogBoost = voz)
        prefs.videoPrefs = p
        val api = prefs.api()
        lifecycleScopeLaunch { runCatching { api.saveVideoPrefs(p) } }
        val idx = player.currentMediaItemIndex
        val e = queue.getOrNull(idx) ?: return
        val pos = if (e.id in fellBack) player.currentPosition + fallbackStart * 1000 else player.currentPosition
        fellBack.remove(e.id)
        queue.forEachIndexed { i, other -> if (i != idx && Downloads.localFile(other.id) == null && !other.audio) player.replaceMediaItem(i, mediaItemFor(other, direct = true)) }
        player.replaceMediaItem(idx, mediaItemFor(e, direct = true))
        player.seekTo(idx, pos)
        player.prepare()
        player.play()
        Toast.makeText(this, if (voz) "Realce de diálogos encendido (tarda unos segundos)" else "Audio normal", Toast.LENGTH_SHORT).show()
    }

    private fun lifecycleScopeLaunch(block: suspend () -> Unit) {
        lifecycleScope.launch { block() }
    }

    // ---------- Canales propios 24/7 ----------
    /** Terminó el programa: se pregunta al server qué toca ahora en el canal y se sigue desde ese minuto. */
    private fun nextOnChannel(canal: String) {
        val api = prefs.api()
        io.execute {
            val on = api.ownChannelNowBlocking(canal)
            val found = on?.let { runCatching { kotlinx.coroutines.runBlocking { api.item(RemoteControl.library, it.itemId) } }.getOrNull() }
            handler.post {
                if (isFinishing || isDestroyed) return@post
                val item = found
                if (on == null || item == null) { finish(); return@post }
                startActivity(PlayerActivity.intent(this, listOf(item), 0, false).putExtra(EXTRA_START_SECONDS, on.offset).putExtra(EXTRA_CANAL, canal))
                finish()
            }
        }
    }

    // ---------- Guardar una escena ----------
    private val sceneTicker = object : Runnable {
        override fun run() {
            val s0 = sceneStart ?: return
            val now = player.currentPosition / 1000.0
            val len = (now - s0).coerceAtLeast(0.0)
            sceneView?.text = "●  Escena ${formatSec(len)} de 1:00  ·  ☰ para terminar"
            if (len >= 60) { finishScene(); return }
            handler.postDelayed(this, 500)
        }
    }

    private fun formatSec(s: Double): String { val t = s.toInt(); return "${t / 60}:${(t % 60).toString().padStart(2, '0')}" }

    private fun startScene() {
        sceneStart = player.currentPosition / 1000.0
        sceneView?.visibility = View.VISIBLE
        handler.post(sceneTicker)
        Toast.makeText(this, "Inicio marcado. Abra ☰ Opciones para terminar (máximo 60 segundos).", Toast.LENGTH_LONG).show()
    }

    private fun cancelScene() {
        sceneStart = null
        handler.removeCallbacks(sceneTicker)
        sceneView?.visibility = View.GONE
    }

    /** Terminar: nota opcional y con cuáles amigos compartirla. El server la corta con ffmpeg (sin convertir si se puede). */
    private fun finishScene() {
        val s0 = sceneStart ?: return
        val e = queue.getOrNull(player.currentMediaItemIndex) ?: return cancelScene()
        var end = player.currentPosition / 1000.0
        if (e.id in fellBack) { cancelScene(); Toast.makeText(this, "En este modo no se pueden guardar escenas", Toast.LENGTH_LONG).show(); return }
        end = end.coerceAtMost(s0 + 60)
        cancelScene()
        if (end - s0 < 2) { Toast.makeText(this, "La escena es demasiado corta", Toast.LENGTH_SHORT).show(); return }
        player.pause()
        val api = prefs.api()
        lifecycleScopeLaunch {
            val friends = runCatching { api.friends().friends }.getOrDefault(emptyList())
            val density = resources.displayMetrics.density
            val note = android.widget.EditText(this).apply { hint = "Una nota (opcional)"; setSingleLine(true) }
            val box = android.widget.LinearLayout(this).apply {
                orientation = android.widget.LinearLayout.VERTICAL
                val pad = (20 * density).toInt(); setPadding(pad, pad / 2, pad, 0)
                addView(note)
            }
            val checks = friends.map { f -> android.widget.CheckBox(this).apply { text = f.name; isChecked = true; box.addView(this) } }
            if (friends.isEmpty()) box.addView(android.widget.TextView(this).apply {
                text = "Todavía no tiene amigos en TicoVibes: la escena queda solo para usted."; setPadding(0, (8 * density).toInt(), 0, 0)
            })
            android.app.AlertDialog.Builder(this)
                .setTitle("Guardar escena de ${formatSec(end - s0)}")
                .setView(box)
                .setPositiveButton("Guardar") { _, _ ->
                    val to = friends.filterIndexed { i, _ -> checks[i].isChecked }.map { it.id }
                    io.execute {
                        val err = api.saveSceneBlocking(e.id, s0, end, note.text.toString(), to)
                        handler.post {
                            Toast.makeText(this, err ?: if (to.isEmpty()) "Escena guardada: se está cortando en el server" else "Escena guardada y compartida", Toast.LENGTH_LONG).show()
                        }
                    }
                    player.play()
                }
                .setNegativeButton("Cancelar") { _, _ -> player.play() }
                .show()
        }
    }

    private fun showAudioDialog(e: QueueEntry) {
        val pick = extras?.audioPick?.get(e.id) ?: 0
        android.app.AlertDialog.Builder(this)
            .setTitle("Idioma del audio")
            .setSingleChoiceItems(e.audioTracks.map { it.label }.toTypedArray(), e.audioTracks.indexOfFirst { it.n == pick }.coerceAtLeast(0)) { d, which ->
                d.dismiss()
                val n = e.audioTracks[which].n
                // En el original (MKV directo) se cambia al momento; con calidad convertida (HLS) se pide al servidor.
                val direct = quality == "original" && e.id !in fellBack
                if (extras?.chooseAudio(e, n, direct) == true) {
                    val idx = player.currentMediaItemIndex
                    val pos = player.currentPosition
                    player.replaceMediaItem(idx, mediaItemFor(e, direct = true))
                    player.seekTo(idx, pos)
                    player.prepare()
                    player.play()
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    // ---------- Imagen en imagen (celular y tablet) ----------
    private fun canPip(): Boolean = !isTvDevice && !musicMode && Build.VERSION.SDK_INT >= 26 &&
        packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

    private fun pipParams(): android.app.PictureInPictureParams {
        val b = android.app.PictureInPictureParams.Builder().setAspectRatio(android.util.Rational(16, 9))
        if (Build.VERSION.SDK_INT >= 31) b.setAutoEnterEnabled(::player.isInitialized && player.isPlaying)
        return b.build()
    }

    private fun enterPip() {
        if (!canPip()) return
        runCatching { enterPictureInPictureMode(pipParams()) }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        // Al salir con el botón de inicio mientras se ve algo: sigue en una ventanita.
        if (canPip() && ::player.isInitialized && player.isPlaying && Build.VERSION.SDK_INT < 31) enterPip()
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        extras?.onPip(isInPictureInPictureMode)
        view?.useController = !isInPictureInPictureMode
        if (isInPictureInPictureMode) { qualityButton?.visibility = View.GONE; togetherButton?.visibility = View.GONE }
    }

    /**
     * Si el dispositivo no puede leer el MKV original (p. ej. audio DTS), se pide al servidor
     * la versión convertida por ffmpeg desde el mismo minuto.
     */
    private fun handleError(error: PlaybackException) {
        val idx = player.currentMediaItemIndex
        val e = queue.getOrNull(idx)
        Diag.log("video", "error ${error.errorCodeName} en ${e?.title ?: "?"} (${player.currentPosition / 1000} s): ${error.message}")
        // El original no se pudo leer (p. ej. un 4K HDR que este Fire TV no decodifica): se pasa a la conversión HLS
        // en 1080p, la misma que usan los demás en Ver juntos, así el server convierte una sola vez para todos.
        // Antes abría otra conversión aparte (?t=) y con dos pantallas el server no daba abasto.
        if (e != null && !e.audio && quality == "original" && e.id !in fellBack && e.id !in triedHls && Downloads.localFile(e.id) == null) {
            triedHls.add(e.id)
            val pos = player.currentPosition
            quality = cr.ticovibes.app.ui.capQuality("1080", prefs.maxQuality)
            updateQualityButton()
            if (VerJuntos.code != null) VerJuntos.note("error del video (${error.errorCodeName}) en el segundo ${pos / 1000}: pasa a ${qualityLabel(quality)}")
            Toast.makeText(this, "Este aparato no puede con el original: cambiando a ${qualityLabel(quality)}…", Toast.LENGTH_SHORT).show()
            player.replaceMediaItem(idx, mediaItemFor(e, direct = true))
            player.seekTo(idx, pos)
            player.prepare()
            player.play()
            return
        }
        if (e != null && e.needsTranscode && fellBack.add(e.id)) {
            val sec = player.currentPosition / 1000
            if (VerJuntos.code != null) VerJuntos.note("error del video (${error.errorCodeName}) en el segundo $sec: pasa a la conversión en vivo")
            fallbackStart = sec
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
        val v = view ?: return super.dispatchKeyEvent(event) // música: la maneja Compose
        // Botón ☰ del control del Fire TV / Android TV: elegir la calidad.
        if (event.keyCode == KeyEvent.KEYCODE_MENU || event.keyCode == KeyEvent.KEYCODE_SETTINGS) {
            if (event.action == KeyEvent.ACTION_UP) showOptions()
            return true
        }
        if (updating && event.keyCode != KeyEvent.KEYCODE_BACK) return true // esperando al servidor
        extras?.handleKey(event)?.let { return it } // Omitir intro / siguiente episodio en pantalla
        if (event.action == KeyEvent.ACTION_DOWN && !v.isControllerFullyVisible) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_DPAD_LEFT -> { player.seekBack(); v.showController(); return true }
                KeyEvent.KEYCODE_DPAD_RIGHT -> { player.seekForward(); v.showController(); return true }
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> { v.showController(); return true }
            }
        }
        return v.dispatchKeyEvent(event) || super.dispatchKeyEvent(event)
    }

    private fun savePosition(paused: Boolean? = null) {
        if (!::player.isInitialized || updating) return
        val id = player.currentMediaItem?.mediaId ?: return
        val entry = queue.firstOrNull { it.id == id } ?: return
        if (entry.audio) return // en música no se guarda progreso
        // En la versión convertida al vuelo la posición es relativa al punto de inicio; no se guarda.
        if (id in fellBack) return
        val dur = player.duration.takeIf { it != C.TIME_UNSET } ?: 0L
        val pos = player.currentPosition
        if (pos < 5_000) return
        // Las versiones (4K, doblada…) comparten un solo progreso.
        entry.group.forEach { prefs.savePosition(it, pos, dur) }
        // Fire TV / Android TV: «Continuar viendo» en la pantalla principal del aparato.
        if (isTvDevice && canalId == null) WatchNext.update(this, entry, pos, dur)
        // También en el servidor, para seguir viendo en otro dispositivo.
        val api = prefs.api()
        val now = System.currentTimeMillis()
        io.execute {
            // Sin conexión queda en cola y se manda al volver (con la hora en que se vio).
            if (!api.saveProgressBlocking(id, pos / 1000, dur / 1000, now, paused)) prefs.queueProgress(id, pos / 1000, dur / 1000, now)
        }
    }

    override fun onStart() { super.onStart(); handler.post(saver); handler.post(watcher) }

    override fun onStop() {
        super.onStop()
        handler.removeCallbacks(saver)
        handler.removeCallbacks(watcher)
        savePosition()
        if (::player.isInitialized && !musicMode) player.pause()
    }

    override fun onDestroy() {
        // Solo sale de Ver juntos quien cierra el video (Atrás o X). Si el sistema cierra la pantalla por su cuenta
        // (protector de pantalla o reposo del Fire TV tras una pausa larga), la sesión sigue abierta para todos.
        VerJuntos.detach(this, leaving = isFinishing && !jamSwitching && !isChangingConfigurations)
        if (RemoteControl.playerActivity === this) { RemoteControl.player = null; RemoteControl.playerActivity = null }
        session?.release()
        extras?.release()
        ia?.release()
        iaX?.release()
        // La música no se detiene al cerrar la pantalla: el servicio la sigue tocando.
        if (::player.isInitialized && !musicMode) player.release()
        io.shutdown()
        super.onDestroy()
    }

    companion object {
        internal const val EXTRA_QUEUE = "queue"
        internal const val EXTRA_INDEX = "index"
        private const val EXTRA_RESUME = "resume"
        const val EXTRA_START_SECONDS = "startSeconds"
        private const val EXTRA_ATTACH = "attach"
        private const val EXTRA_ENDLESS = "endless"
        /** Ya pasaron los tráilers del modo cine (o no se quieren). */
        const val EXTRA_NO_CINE = "noCine"
        /** Canal propio 24/7 que se está viendo. */
        const val EXTRA_CANAL = "canal"

        /** Arma lo que el reproductor toca para una película, episodio o canción. */
        private fun buildItem(ctx: Context, prefs: Prefs, e: QueueEntry, direct: Boolean, startSeconds: Long, quality: String, audio: Int = 0, subDelay: Double = 0.0,
                              voz: Boolean = false): MediaItem {
            val api = prefs.api()
            val item = Item(e.id, if (e.audio) "audio" else "video", e.title, e.subtitle, "", "", 0, 0,
                e.needsTranscode, null, null, null, null, null, null, null)
            // Subtítulos .srt/.vtt que el servidor encuentra junto al video (convertidos a WebVTT).
            // En la versión convertida al vuelo el video arranca en "startSeconds", así que se desplazan.
            val local = Downloads.localFile(e.id)
            val subs = e.subs.mapIndexed { i, (lang, label) ->
                val localSub = Downloads.subFile(e.id, i).takeIf { local != null && it.exists() }
                val url = localSub?.let { Uri.fromFile(it).toString() }
                    ?: api.subtitleUrl(e.id, i, if (!direct) startSeconds else 0L, subDelay)
                MediaItem.SubtitleConfiguration.Builder(Uri.parse(url))
                    .setMimeType(MimeTypes.TEXT_VTT)
                    .setLanguage(lang)
                    .setLabel(label)
                    .build()
            }
            // Música: si el aparato no puede con Atmos/TrueHD/AC-3, el servidor manda AAC estéreo.
            // Descargado: se reproduce del archivo, sin conexión.
            // «Mejorada» solo para los videos que la tienen lista; los demás de la lista van en original.
            val q0 = if (quality == "mejorada" && e.id !in IaExtrasPlayer.mejoradas) "original" else quality
            // Realce de diálogos: el audio se rearma en el server, así que va por HLS (en «Original», a 1080p).
            val q = if (voz && local == null && q0 == "original") "1080" else q0
            val hls = local == null && !e.audio && direct && q != "original" && q != "mejorada"
            val query = listOfNotNull(if (audio > 0) "a=$audio" else null, if (voz && hls) "voz=1" else null).joinToString("&")
            val url = if (local != null) Uri.fromFile(local).toString()
                else if (q == "mejorada" && !e.audio) "${api.baseUrl}/stream/${e.id}?v=mejorada"
                else if (e.audio && !AudioSupport.canPlay(ctx, e.audioCodec)) "${api.baseUrl}/stream/${e.id}?stereo=1"
                else if (hls) api.withToken("${api.baseUrl}/hls/${e.id}/$q/index.m3u8" + if (query.isNotEmpty()) "?$query" else "")
                else api.streamUrl(item, direct, startSeconds)
            return MediaItem.Builder()
                .setMediaId(e.id)
                .setUri(Uri.parse(url))
                .apply { if (hls) setMimeType(MimeTypes.APPLICATION_M3U8) }
                .setSubtitleConfigurations(subs)
                .setMediaMetadata(
                    MediaMetadata.Builder().setTitle(e.title).setSubtitle(e.subtitle).setArtist(e.subtitle)
                        .setExtras(Bundle().apply { putBoolean("atmos", e.atmos); putBoolean("audio", e.audio) })
                        .setArtworkUri(Downloads.posterFile(e.id).takeIf { local != null && it.exists() }?.let { Uri.fromFile(it) }
                            ?: Uri.parse(api.withToken("${api.baseUrl}/art/${e.id}"))).build()
                )
                .build()
        }

        /** Canción lista para la fila de música ("Reproducir después" y "Agregar a la cola"). */
        fun musicItem(ctx: Context, it: Item): MediaItem =
            buildItem(ctx, Prefs(ctx), QueueEntry(it.id, it.title, it.series ?: it.folder, it.needsTranscode, true,
                audioCodec = it.audioCodec, atmos = it.atmos), direct = true, startSeconds = 0, quality = "original")

        fun attachIntent(ctx: Context): Intent =
            Intent(ctx, PlayerActivity::class.java).putExtra(EXTRA_ATTACH, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)

        /**
         * Aleatorio de toda la biblioteca: nunca se detiene; al acabarse la fila vuelve a mezclar
         * (empieza por lo no escuchado últimamente).
         */
        fun shuffleIntent(ctx: Context, items: List<Item>): Intent {
            val order = ShuffleHistory.order(ctx, items)
            MusicService.endlessPool = items.takeIf { it.size > 1 }
            // La fila empieza con una tanda de 200; las demás se agregan solas al acercarse el final.
            return intent(ctx, order.take(200), 0, false).putExtra(EXTRA_ENDLESS, true)
        }

        /** Lo de un archivo que el reproductor necesita, en JSON. */
        private fun entryJson(it: Item): JSONObject = JSONObject()
            .put("id", it.id)
            .put("title", it.title)
            .put("subtitle", it.series ?: it.folder)
            .put("nt", it.needsTranscode)
            .put("audio", it.isAudio)
            .put("codec", it.audioCodec ?: "")
            .put("atmos", it.atmos)
            .put("ep", it.isEpisode)
            .put("audioLang", it.audioLang ?: "")
            .apply {
                it.intro?.let { i -> put("intro", JSONArray().put(i.first).put(i.second)) }
                it.credits?.let { c -> put("credits", c) }
                it.versionLabel?.let { l -> put("label", l) }
                if (it.chapters.isNotEmpty()) put("chapters", JSONArray().apply {
                    it.chapters.forEach { c -> put(JSONObject().put("start", c.start).put("title", c.title)) }
                })
            }
            .put("audioTracks", JSONArray().apply {
                it.audioTracks.forEach { t -> put(JSONObject().put("n", t.n).put("lang", t.lang ?: "").put("label", t.label)) }
            })
            .put("subs", JSONArray().apply {
                it.subtitles.forEach { s -> put(JSONObject().put("lang", s.lang ?: "").put("label", s.label).put("forced", s.forced)) }
            })

        fun intent(ctx: Context, items: List<Item>, index: Int, resume: Boolean): Intent {
            val prefs = Prefs(ctx)
            val arr = JSONArray()
            items.forEach {
                if (it.versions.size < 2) { arr.put(entryJson(it)); return@forEach }
                // Varias versiones: se toca la que la persona eligió (o la mejor) y se puede cambiar mientras se ve.
                val chosen = prefs.preferredVersion(it)
                arr.put(entryJson(chosen)
                    .put("versionKey", prefs.versionKey(it))
                    .put("versions", JSONArray().apply { it.versions.forEach { v -> put(entryJson(v)) } }))
            }
            return Intent(ctx, PlayerActivity::class.java)
                .putExtra(EXTRA_QUEUE, arr.toString())
                .putExtra(EXTRA_INDEX, index)
                .putExtra(EXTRA_RESUME, resume)
        }

        private fun parseQueue(json: String): List<QueueEntry> {
            val arr = JSONArray(json)
            return (0 until arr.length()).map { parseEntry(arr.getJSONObject(it)) }
        }

        private fun parseEntry(o: JSONObject): QueueEntry {
            val subs = o.optJSONArray("subs")
            val tracks = o.optJSONArray("audioTracks")
            val intro = o.optJSONArray("intro")
            val versions = o.optJSONArray("versions")
            val chapters = o.optJSONArray("chapters")
            return QueueEntry(
                o.getString("id"), o.optString("title"), o.optString("subtitle"), o.optBoolean("nt"), o.optBoolean("audio"),
                (0 until (subs?.length() ?: 0)).map { i ->
                    val so = subs!!.getJSONObject(i)
                    so.optString("lang").ifBlank { null } to so.optString("label")
                },
                o.optString("codec").ifBlank { null },
                o.optBoolean("atmos"),
                intro = intro?.takeIf { a -> a.length() == 2 }?.let { a -> a.optDouble(0) to a.optDouble(1) },
                credits = o.optDouble("credits").takeIf { c -> !c.isNaN() },
                audioTracks = (0 until (tracks?.length() ?: 0)).map { i ->
                    val t = tracks!!.getJSONObject(i)
                    cr.ticovibes.app.data.AudioTrack(t.optInt("n"), t.optString("lang").ifBlank { null }, t.optString("label"))
                },
                audioLang = o.optString("audioLang").ifBlank { null },
                forcedSubs = (0 until (subs?.length() ?: 0)).filter { i -> subs!!.getJSONObject(i).optBoolean("forced") }.toSet(),
                isEpisode = o.optBoolean("ep"),
                versions = (0 until (versions?.length() ?: 0)).map { i -> parseEntry(versions!!.getJSONObject(i)) },
                versionLabel = o.optString("label").ifBlank { null },
                versionKey = o.optString("versionKey").ifBlank { null },
                chapters = (0 until (chapters?.length() ?: 0)).map { i ->
                    val c = chapters!!.getJSONObject(i)
                    cr.ticovibes.app.data.Chapter(c.optDouble("start", 0.0), c.optString("title"))
                },
            )
        }
    }
}
