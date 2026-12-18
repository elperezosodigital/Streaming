package cr.ticovibes.app

import android.app.Activity
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

/**
 * Inteligencia artificial en el reproductor de video (celular, tablet y Fire TV). Igual que el iPhone (VideoPlayerView.swift):
 * - «Lo que pasó antes»: en los primeros 40 segundos de un episodio, las sinopsis de los 2 o 3 anteriores.
 * - Reparto al pausar (tipo X-Ray): quién sale en el episodio o la película, con foto.
 * - «Ajustar subtítulos automáticamente» (☰ Opciones): el server escucha el audio y corre los subtítulos.
 */
@OptIn(UnstableApi::class)
class IaPlayer(
    private val activity: Activity,
    private val player: ExoPlayer,
    private val root: FrameLayout,
    private val queue: List<PlayerActivity.QueueEntry>,
    prefs: Prefs,
    /** Volver a cargar el video con los subtítulos ya corridos (nombre de la pista para dejarla elegida). */
    private val reloadSubs: (String) -> Unit,
) {
    private val api: Api = prefs.api()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val handler = Handler(Looper.getMainLooper())
    private val density = activity.resources.displayMetrics.density
    private fun dp(v: Int) = (v * density).toInt()
    private val current get() = queue.getOrNull(player.currentMediaItemIndex)

    private val beforeButton = Button(activity).apply {
        text = "Lo que pasó antes"
        isAllCaps = false
        textSize = 15f
        tag = "overlay"
        setTextColor(Color.WHITE)
        background = GradientDrawable().apply {
            setColor(Color.argb(0xC0, 20, 20, 20)); cornerRadius = 6 * density
            setStroke(dp(1), Color.argb(0xCC, 255, 255, 255))
        }
        setPadding(dp(16), dp(8), dp(16), dp(8))
        visibility = View.GONE
        isFocusable = true
        setOnFocusChangeListener { v, f -> v.scaleX = if (f) 1.08f else 1f; v.scaleY = v.scaleX }
        setOnClickListener { showBefore() }
    }
    private val castList = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private val castTitle = TextView(activity).apply { setTextColor(0xD9FFFFFF.toInt()); textSize = 12f; setTypeface(typeface, Typeface.BOLD) }
    private val castPanel = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        background = GradientDrawable().apply { setColor(Color.argb(0xD0, 12, 12, 12)); cornerRadius = 8 * density }
        setPadding(dp(12), dp(10), dp(12), dp(10))
        visibility = View.GONE
        addView(castTitle)
        addView(ScrollView(activity).apply { addView(castList) }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    }

    /** Reparto ya pedido por video (lista vacía = no hay). */
    private val cast = mutableMapOf<String, List<Api.CastMember>>()
    private var castShownFor: String? = null
    private var pausedSince = 0L
    private var beforeFor: String? = null
    private var beforeHiddenFor: String? = null

    fun attach() {
        root.addView(beforeButton, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.START).apply { setMargins(dp(28), 0, 0, dp(96)) })
        root.addView(castPanel, FrameLayout.LayoutParams(dp(280), FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.START).apply { setMargins(dp(20), dp(72), 0, dp(120)) })
        player.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
                hideCast(); beforeButton.visibility = View.GONE; beforeFor = null
            }
        })
        handler.post(ticker)
    }

    fun release() { handler.removeCallbacksAndMessages(null); scope.cancel() }

    private val ticker = object : Runnable {
        override fun run() { handler.postDelayed(this, 500); check() }
    }

    private fun check() {
        val e = current ?: return
        if (e.audio) return
        // «Lo que pasó antes»: episodios, los primeros 40 segundos (si hay anteriores).
        val pos = player.currentPosition / 1000
        if (e.isEpisode && pos < 40 && beforeHiddenFor != e.id) {
            if (beforeFor != e.id) {
                beforeFor = e.id
                scope.launch {
                    val eps = runCatching { api.antes(e.id) }.getOrNull().orEmpty()
                    if (eps.isNotEmpty() && current?.id == e.id) { before = e.id to eps; beforeButton.visibility = View.VISIBLE }
                }
            }
        } else if (beforeButton.visibility == View.VISIBLE) beforeButton.visibility = View.GONE
        // Reparto: en pausa (no cargando) por casi un segundo.
        val paused = !player.playWhenReady && player.playbackState == Player.STATE_READY
        if (!paused) { pausedSince = 0; if (castPanel.visibility == View.VISIBLE) hideCast(); return }
        if (pausedSince == 0L) pausedSince = System.currentTimeMillis()
        if (System.currentTimeMillis() - pausedSince < 900 || castShownFor == e.id && castPanel.visibility == View.VISIBLE) return
        showCast(e)
    }

    private var before: Pair<String, List<Api.AntesEp>>? = null

    /** También sale en ☰ Opciones (en la tele es más fácil llegar ahí que al botón). */
    fun showBefore() {
        val e = current ?: return
        val eps = before?.takeIf { it.first == e.id }?.second
        if (eps == null) {
            scope.launch {
                val list = runCatching { api.antes(e.id) }.getOrNull().orEmpty()
                if (list.isEmpty()) toast("Este es el primer episodio: no hay nada antes.")
                else { before = e.id to list; showBefore() }
            }
            return
        }
        player.pause()
        beforeHiddenFor = e.id
        beforeButton.visibility = View.GONE
        val text = eps.joinToString("\n\n") { ep -> "${ep.code} · ${ep.title}\n${ep.plot ?: "(sin resumen)"}" }
        android.app.AlertDialog.Builder(activity)
            .setTitle("Lo que pasó antes")
            .setMessage(text)
            .setPositiveButton("Seguir viendo") { _, _ -> player.play() }
            .show()
    }

    private fun hideCast() { castPanel.visibility = View.GONE; castShownFor = null }

    private fun showCast(e: PlayerActivity.QueueEntry) {
        castShownFor = e.id
        val have = cast[e.id]
        if (have == null) {
            cast[e.id] = emptyList() // mientras llega, no se pide otra vez
            scope.launch {
                val list = runCatching { api.reparto(e.id) }.getOrNull().orEmpty().take(8)
                cast[e.id] = list
                if (current?.id == e.id && !player.playWhenReady) fillCast(e, list)
            }
            return
        }
        fillCast(e, have)
    }

    private fun fillCast(e: PlayerActivity.QueueEntry, list: List<Api.CastMember>) {
        if (list.isEmpty()) return
        castTitle.text = if (e.isEpisode) "EN ESTE EPISODIO" else "EN ESTA PELÍCULA"
        castList.removeAllViews()
        list.forEach { c ->
            val photo = ImageView(activity).apply {
                scaleType = ImageView.ScaleType.CENTER_CROP
                background = GradientDrawable().apply { setColor(Color.argb(0x60, 255, 255, 255)); cornerRadius = 4 * density }
                clipToOutline = true
            }
            val row = LinearLayout(activity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(6), 0, 0)
                addView(photo, LinearLayout.LayoutParams(dp(40), dp(52)))
                addView(LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(dp(10), 0, 0, 0)
                    addView(TextView(activity).apply { text = c.name; setTextColor(Color.WHITE); textSize = 14f; setTypeface(typeface, Typeface.BOLD); maxLines = 1 })
                    c.character?.let { ch -> addView(TextView(activity).apply { text = ch; setTextColor(0xBFFFFFFF.toInt()); textSize = 12f; maxLines = 1 }) }
                })
            }
            castList.addView(row)
            c.photo?.let { url -> scope.launch { loadPhoto(url)?.let { bmp -> photo.setImageBitmap(bmp) } } }
        }
        castPanel.visibility = View.VISIBLE
    }

    private suspend fun loadPhoto(url: String) = withContext(Dispatchers.IO) {
        runCatching {
            val conn = URL(url).openConnection() as HttpURLConnection
            try {
                conn.connectTimeout = 5000; conn.readTimeout = 10000
                api.headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
                if (conn.responseCode != 200) null else conn.inputStream.use { BitmapFactory.decodeStream(it) }
            } finally { conn.disconnect() }
        }.getOrNull()
    }

    // ---------- Ajustar subtítulos ----------
    /** Número de la pista de subtítulos que se está viendo (según su nombre), o null. */
    fun shownSubtitle(e: PlayerActivity.QueueEntry): Int? {
        val group = player.currentTracks.groups.firstOrNull { it.type == C.TRACK_TYPE_TEXT && it.isSelected } ?: return null
        val label = group.mediaTrackGroup.getFormat(0).label ?: return null
        return e.subs.indexOfFirst { it.second == label }.takeIf { it >= 0 }
    }

    fun adjustSubtitles() {
        val e = current ?: return
        val n = shownSubtitle(e)
        if (n == null) { toast("Primero elija los subtítulos que se ven desfasados (en el botón de subtítulos)."); return }
        val label = e.subs[n].second
        toast("El server está escuchando el audio para ajustar «$label». Tarda unos minutos.")
        scope.launch {
            var info = runCatching { api.adjustSubs(e.id, n) }.getOrElse { toast(it.message ?: "No se pudo ajustar"); return@launch }
            // Se pregunta cada 4 segundos hasta que termine (máximo 15 minutos).
            var waited = 0
            while ((info.state == "esperando" || info.state == "trabajando") && waited < 900) {
                delay(4000); waited += 4
                info = runCatching { api.syncInfo(e.id, n) }.getOrNull() ?: continue
            }
            when {
                info.state == "error" -> toast(info.error ?: "No se pudo ajustar")
                info.state != "listo" -> toast("El ajuste sigue en la PC; vuelva a abrir el video en un rato.")
                !info.changed -> toast("Los subtítulos ya estaban a tiempo.")
                else -> {
                    val sign = if (info.offset > 0) "+" else ""
                    toast("Subtítulos ajustados ($sign${"%.1f".format(info.offset)} s).")
                    if (current?.id == e.id) reloadSubs(label)
                }
            }
        }
    }

    private fun toast(msg: String) = Toast.makeText(activity, msg, Toast.LENGTH_LONG).show()
}
