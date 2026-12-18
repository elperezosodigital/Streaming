package cr.ticovibes.app

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.DefaultTimeBar
import androidx.media3.ui.PlayerView
import androidx.media3.ui.SubtitleView
import androidx.media3.ui.TimeBar
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.Trickplay
import cr.ticovibes.app.data.VideoPrefs
import java.util.concurrent.Executors

/**
 * Funciones tipo Netflix del reproductor de video (celular, tablet y Fire TV):
 * - «Omitir intro» mientras suena la intro (o saltarla sola, si la persona lo eligió en su perfil).
 * - En los créditos, el siguiente episodio con cuenta regresiva de 10 s («Ver ahora» / «Ver créditos»).
 * - «¿Sigues viendo?» después de 3 episodios seguidos sin tocar nada en hora y media.
 * - Miniaturas al mover la barra (también con ◀ ▶ del control de la tele).
 * - Idioma del audio y subtítulos según el perfil, y el estilo de los subtítulos (tamaño, color, fondo).
 */
@OptIn(UnstableApi::class)
class VideoExtras(
    private val activity: Activity,
    private val player: ExoPlayer,
    private val view: PlayerView,
    private val root: FrameLayout,
    private val queue: List<PlayerActivity.QueueEntry>,
    private val prefs: Prefs,
    private val isTv: Boolean,
) {
    val video: VideoPrefs = prefs.videoPrefs
    private val handler = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private val density = activity.resources.displayMetrics.density
    private fun dp(v: Int) = (v * density).toInt()

    /** Pista de audio elegida por video (número que se le pide al servidor). */
    val audioPick = mutableMapOf<String, Int>()
    private var tracksAppliedFor: String? = null
    /** Pista de subtítulos elegida a mano que hay que mantener al recargar el video (por id del video). */
    private val keepSub = mutableMapOf<String, String>()

    fun preferSubtitle(id: String, label: String) { keepSub[id] = label; tracksAppliedFor = null }
    private var skippedIntroFor: String? = null
    private var nextDismissedFor: String? = null
    private var nextLeft = -1
    private var autoNexts = 0
    private var lastTouch = System.currentTimeMillis()
    var inPip = false

    private val current get() = queue.getOrNull(player.currentMediaItemIndex)

    // ---------- Vistas sobre el video ----------
    private fun boxBg(alpha: Int = 0xD9) = GradientDrawable().apply { setColor(Color.argb(alpha, 12, 12, 12)); cornerRadius = 8 * density }
    private fun overlayButton(text: String, primary: Boolean = false) = Button(activity).apply {
        this.text = text
        isAllCaps = false
        textSize = 15f
        tag = "overlay"
        setTextColor(if (primary) Color.BLACK else Color.WHITE)
        background = GradientDrawable().apply {
            setColor(if (primary) Color.WHITE else Color.argb(0xC0, 20, 20, 20)); cornerRadius = 6 * density
            setStroke(dp(1), Color.argb(0xCC, 255, 255, 255))
        }
        setPadding(dp(16), dp(8), dp(16), dp(8))
        isFocusable = true
        setOnFocusChangeListener { v, f -> v.scaleX = if (f) 1.08f else 1f; v.scaleY = v.scaleX }
    }

    private val skipButton = overlayButton("Omitir intro").apply { visibility = View.GONE; setOnClickListener { skipIntro() } }
    private val nextTitle = TextView(activity).apply { setTextColor(Color.WHITE); textSize = 15f; setTypeface(typeface, Typeface.BOLD); maxLines = 2 }
    private val nextCount = TextView(activity).apply { setTextColor(0xD9FFFFFF.toInt()); textSize = 13f }
    private val nextNow = overlayButton("▶  Ver ahora", primary = true).apply { setOnClickListener { touched(); goNext() } }
    private val nextCredits = overlayButton("Ver créditos").apply { setOnClickListener { touched(); dismissNext() } }
    private val nextCard = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        background = boxBg()
        setPadding(dp(14), dp(12), dp(14), dp(12))
        visibility = View.GONE
        addView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            addView(TextView(activity).apply { text = "SIGUIENTE EPISODIO"; textSize = 11f; setTextColor(0xBFFFFFFF.toInt()) })
            addView(nextTitle)
            addView(nextCount)
        }, LinearLayout.LayoutParams(dp(210), LinearLayout.LayoutParams.WRAP_CONTENT))
        addView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            addView(nextNow)
            addView(nextCredits, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(6) })
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { leftMargin = dp(12) })
    }
    private val stillKeep = overlayButton("Seguir viendo", primary = true).apply { setOnClickListener { keepWatching() } }
    private val stillCard = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        setBackgroundColor(0xCC000000.toInt())
        visibility = View.GONE
        isClickable = true
        addView(TextView(activity).apply { text = "¿Sigues viendo?"; textSize = 24f; setTextColor(Color.WHITE); setTypeface(typeface, Typeface.BOLD); gravity = Gravity.CENTER })
        addView(LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            addView(stillKeep)
            addView(overlayButton("Ya no").apply { setOnClickListener { activity.finish() } },
                LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { leftMargin = dp(12) })
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(18) })
    }
    private val thumbImage = ImageView(activity).apply { scaleType = ImageView.ScaleType.FIT_XY }
    private val thumbTime = TextView(activity).apply { setTextColor(Color.WHITE); textSize = 12f; gravity = Gravity.CENTER }
    private val thumbBox = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        background = boxBg(0xEE)
        setPadding(dp(3), dp(3), dp(3), dp(3))
        visibility = View.GONE
        addView(thumbImage, LinearLayout.LayoutParams(dp(176), dp(99)))
        addView(thumbTime, LinearLayout.LayoutParams(dp(176), LinearLayout.LayoutParams.WRAP_CONTENT))
    }

    fun attach() {
        root.addView(skipButton, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.END).apply { setMargins(0, 0, dp(28), dp(96)) })
        root.addView(nextCard, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.END).apply { setMargins(0, 0, dp(28), dp(96)) })
        root.addView(thumbBox, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.START))
        root.addView(stillCard, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        applySubtitleStyle()
        // Si la persona no quiere que el siguiente empiece solo, se detiene al final de cada episodio.
        player.pauseAtEndOfMediaItems = !video.autoNext && queue.any { it.isEpisode }
        view.findViewById<DefaultTimeBar>(androidx.media3.ui.R.id.exo_progress)?.addListener(object : TimeBar.OnScrubListener {
            override fun onScrubStart(timeBar: TimeBar, position: Long) { touched(); showThumb(timeBar as View, position) }
            override fun onScrubMove(timeBar: TimeBar, position: Long) { showThumb(timeBar as View, position) }
            override fun onScrubStop(timeBar: TimeBar, position: Long, canceled: Boolean) { thumbBox.visibility = View.GONE }
        })
        player.addListener(object : Player.Listener {
            override fun onTracksChanged(tracks: Tracks) = applyTracks(tracks)
            override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
                hideNext(); stillCard.visibility = View.GONE; skipButton.visibility = View.GONE
                tracksAppliedFor = null
                loadTrick()
            }
        })
        handler.post(ticker)
        loadTrick()
    }

    fun release() { handler.removeCallbacksAndMessages(null); io.shutdown() }

    fun touched() { lastTouch = System.currentTimeMillis(); autoNexts = 0 }

    /** Pista de audio con la que empieza cada video: la del idioma preferido, si la tiene. */
    fun startAudio(e: PlayerActivity.QueueEntry): Int =
        audioPick.getOrPut(e.id) { e.audioTracks.firstOrNull { video.audioLang.isNotEmpty() && it.lang == video.audioLang }?.n ?: 0 }

    // ---------- Intro y créditos ----------
    private val ticker = object : Runnable {
        override fun run() { handler.postDelayed(this, 500); check() }
    }

    private fun creditsAt(e: PlayerActivity.QueueEntry): Double {
        val d = player.duration.takeIf { it != C.TIME_UNSET }?.div(1000.0) ?: return Double.MAX_VALUE
        e.credits?.let { if (it < d) return it }
        return if (d > 60) d - 25 else Double.MAX_VALUE
    }

    private fun check() {
        val e = current ?: return
        if (e.audio || inPip) { skipButton.visibility = View.GONE; return }
        val t = player.currentPosition / 1000.0
        val intro = e.intro
        val inIntro = intro != null && t >= intro.first && t < intro.second - 1
        if (inIntro && video.autoSkipIntro && skippedIntroFor != e.id) { skippedIntroFor = e.id; player.seekTo((intro!!.second * 1000).toLong()); return }
        val showSkip = inIntro && nextCard.visibility != View.VISIBLE
        if (showSkip != (skipButton.visibility == View.VISIBLE)) {
            skipButton.visibility = if (showSkip) View.VISIBLE else View.GONE
            if (showSkip && isTv) skipButton.requestFocus()
        }
        val hasNext = e.isEpisode && player.hasNextMediaItem()
        if (!hasNext || !player.isPlaying) return
        if (t >= creditsAt(e) && nextCard.visibility != View.VISIBLE && nextDismissedFor != e.id && stillCard.visibility != View.VISIBLE) {
            // Tres episodios seguidos sin tocar nada: «¿Sigues viendo?» (igual que en la web y el iPhone).
            if (autoNexts >= 3) { askStillWatching(); return }
            showNext()
        } else if (t < creditsAt(e) - 2 && nextCard.visibility == View.VISIBLE) hideNext()
    }

    private fun skipIntro() {
        val e = current ?: return
        touched()
        e.intro?.let { player.seekTo((it.second * 1000).toLong()) }
        skipButton.visibility = View.GONE
    }

    private val countdown = object : Runnable {
        override fun run() {
            if (nextCard.visibility != View.VISIBLE || nextLeft < 0) return
            handler.postDelayed(this, 1000)
            if (!player.isPlaying) return
            nextLeft--
            if (nextLeft <= 0) { autoNexts++; goNext(); return }
            nextCount.text = "Empieza en $nextLeft s"
        }
    }

    private fun showNext() {
        val next = queue.getOrNull(player.currentMediaItemIndex + 1) ?: return
        nextTitle.text = next.title
        skipButton.visibility = View.GONE
        nextCard.visibility = View.VISIBLE
        if (isTv) nextNow.requestFocus()
        handler.removeCallbacks(countdown)
        if (video.autoNext) {
            nextLeft = 10
            nextCount.text = "Empieza en 10 s"
            nextCount.visibility = View.VISIBLE
            handler.postDelayed(countdown, 1000)
        } else { nextLeft = -1; nextCount.visibility = View.GONE }
    }

    private fun hideNext() { handler.removeCallbacks(countdown); nextLeft = -1; nextCard.visibility = View.GONE }
    private fun dismissNext() { nextDismissedFor = current?.id; hideNext() }
    private fun goNext() { hideNext(); if (player.hasNextMediaItem()) { player.seekToNextMediaItem(); player.play() } }

    private fun askStillWatching() {
        player.pause()
        view.hideController()
        stillCard.visibility = View.VISIBLE
        stillKeep.requestFocus()
    }

    private fun keepWatching() {
        stillCard.visibility = View.GONE
        touched()
        val e = current
        if (e != null && player.hasNextMediaItem() && player.currentPosition / 1000.0 >= creditsAt(e)) goNext() else player.play()
    }

    /** Fire TV: con «Omitir intro» o el siguiente episodio en pantalla, OK y las flechas van a esos botones. */
    fun handleKey(event: KeyEvent): Boolean? {
        if (event.action == KeyEvent.ACTION_DOWN) touched()
        val overlayShown = skipButton.visibility == View.VISIBLE || nextCard.visibility == View.VISIBLE || stillCard.visibility == View.VISIBLE
        if (!overlayShown || view.isControllerFullyVisible) return null
        val f = activity.currentFocus
        if (f?.tag != "overlay") {
            when {
                stillCard.visibility == View.VISIBLE -> stillKeep.requestFocus()
                nextCard.visibility == View.VISIBLE -> nextNow.requestFocus()
                else -> skipButton.requestFocus()
            }
        }
        return when (event.keyCode) {
            // Las maneja el botón que tiene el foco (foco normal de Android).
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN ->
                activity.window.superDispatchKeyEvent(event)
            else -> null
        }
    }

    // ---------- Idioma del audio y subtítulos ----------
    /** Elegidos según el perfil cuando aparecen las pistas del video (una vez por video). */
    private fun applyTracks(tracks: Tracks) {
        val e = current ?: return
        if (e.audio || tracksAppliedFor == e.id || tracks.groups.isEmpty()) return
        tracksAppliedFor = e.id
        val builder = player.trackSelectionParameters.buildUpon()
        // Audio: en el original (MKV directo) vienen todas las pistas; con HLS ya llega la elegida.
        val audioGroups = tracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        val pick = audioPick[e.id] ?: 0
        if (audioGroups.size == e.audioTracks.size && audioGroups.size > 1 && pick < audioGroups.size) {
            builder.setOverrideForType(TrackSelectionOverride(audioGroups[pick].mediaTrackGroup, 0))
        }
        // Subtítulos: «auto» = en español si el audio no es español (si lo es, solo los forzados).
        val want = subtitleFor(e)
        val textGroups = tracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }
        val label = keepSub[e.id] ?: want?.let { e.subs.getOrNull(it)?.second }
        val group = label?.let { l -> textGroups.lastOrNull { g -> g.mediaTrackGroup.getFormat(0).label == l } }
        if (group != null) {
            builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, 0))
        } else {
            builder.clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
        }
        player.trackSelectionParameters = builder.build()
    }

    private fun subtitleFor(e: PlayerActivity.QueueEntry): Int? {
        if (e.subs.isEmpty() || video.subLang == "off") return null
        val audioLang = e.audioTracks.firstOrNull { it.n == (audioPick[e.id] ?: 0) }?.lang ?: e.audioLang
        var want = video.subLang
        if (want == "auto") {
            if (audioLang == "es") return e.subs.indices.firstOrNull { it in e.forcedSubs && (e.subs[it].first ?: "").startsWith("es") }
            want = "es"
        }
        return e.subs.indices.firstOrNull { it !in e.forcedSubs && ((e.subs[it].first ?: "").startsWith(want) ||
            (want == "es" && e.subs[it].second.lowercase().contains("espa"))) }
    }

    /** Elegir otro idioma mientras se ve. true si hay que recargar (HLS); en el original se cambia al momento. */
    fun chooseAudio(e: PlayerActivity.QueueEntry, n: Int, direct: Boolean): Boolean {
        audioPick[e.id] = n
        touched()
        if (!direct) return true
        tracksAppliedFor = null
        applyTracks(player.currentTracks)
        return false
    }

    private fun applySubtitleStyle() {
        val sv: SubtitleView = view.subtitleView ?: return
        sv.setApplyEmbeddedStyles(false)
        sv.setStyle(CaptionStyleCompat(video.colorArgb,
            if (video.subBg == "box") 0xBF000000.toInt() else Color.TRANSPARENT, Color.TRANSPARENT,
            if (video.subBg == "none") CaptionStyleCompat.EDGE_TYPE_NONE else CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW,
            Color.BLACK, Typeface.DEFAULT_BOLD))
        sv.setFractionalTextSize(SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * video.sizeScale)
    }

    // ---------- Miniaturas al adelantar ----------
    private var trick: Trickplay? = null
    private var trickId: String? = null
    private val sheets = mutableMapOf<Int, Bitmap>()
    private val loading = mutableSetOf<Int>()

    private fun loadTrick() {
        val e = current ?: return
        if (e.audio || trickId == e.id) return
        trickId = e.id; trick = null; sheets.clear(); loading.clear()
        if (Downloads.localFile(e.id) != null) return
        val api = prefs.api()
        val id = e.id
        io.execute {
            // Si la PC aún las está haciendo, se pregunta otra vez cada minuto (hasta 3 veces).
            repeat(3) {
                if (trickId != id) return@execute
                val t = api.trickplayBlocking(id)
                if (t != null) { handler.post { if (trickId == id) trick = t }; return@execute }
                Thread.sleep(60_000)
            }
        }
    }

    /** Nombre del capítulo en ese segundo (si el archivo trae capítulos con nombre). */
    private fun chapterAt(e: PlayerActivity.QueueEntry?, sec: Double): String? =
        e?.chapters?.lastOrNull { it.start <= sec + 0.5 }?.title

    private fun showThumb(bar: View, positionMs: Long) {
        val s = positionMs / 1000
        val time = if (s >= 3600) String.format("%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) else String.format("%d:%02d", s / 60, s % 60)
        val chapter = chapterAt(current, positionMs / 1000.0)
        thumbTime.text = if (chapter != null) "$time · $chapter" else time
        val t = trick
        val id = trickId
        var h = dp(26)
        if (t != null && id != null) {
            val n = (positionMs / 1000.0 / t.interval).toInt().coerceIn(0, t.count - 1)
            val per = t.cols * t.rows
            val sheetN = n / per; val k = n % per
            val sheet = sheets[sheetN]
            if (sheet == null) {
                if (loading.add(sheetN)) {
                    val api = prefs.api()
                    io.execute { val b = api.trickplaySheetBlocking(id, sheetN); handler.post { if (b != null && trickId == id) sheets[sheetN] = b else loading.remove(sheetN) } }
                }
                if (chapter == null) return
                thumbImage.visibility = View.GONE
            } else {
                val x = (k % t.cols) * t.width; val y = (k / t.cols) * t.height
                if (x + t.width > sheet.width || y + t.height > sheet.height) return
                thumbImage.setImageBitmap(Bitmap.createBitmap(sheet, x, y, t.width, t.height))
                thumbImage.layoutParams = thumbImage.layoutParams.apply { width = dp(176); height = dp(176) * t.height / t.width }
                thumbImage.visibility = View.VISIBLE
                h += dp(176) * t.height / t.width
            }
        } else {
            // Sin miniaturas: solo la hora y el nombre del capítulo.
            if (chapter == null) return
            thumbImage.visibility = View.GONE
        }
        // Encima de la barra, en el punto al que se movió.
        val barLoc = IntArray(2); bar.getLocationInWindow(barLoc)
        val rootLoc = IntArray(2); root.getLocationInWindow(rootLoc)
        val dur = player.duration.takeIf { it > 0 } ?: return
        val px = barLoc[0] - rootLoc[0] + bar.width * positionMs / dur
        val w = dp(182)
        thumbBox.translationX = (px - w / 2f).coerceIn(0f, (root.width - w).toFloat().coerceAtLeast(0f))
        thumbBox.translationY = (barLoc[1] - rootLoc[1] - h - dp(12)).toFloat().coerceAtLeast(0f)
        thumbBox.visibility = View.VISIBLE
    }

    /** Imagen en imagen: sin botones encima del video. */
    fun onPip(pip: Boolean) {
        inPip = pip
        if (pip) { skipButton.visibility = View.GONE; hideNext(); thumbBox.visibility = View.GONE }
    }
}
