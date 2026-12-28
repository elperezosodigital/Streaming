package cr.ticovibes.app

import android.app.AlertDialog
import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.Route
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Extras con inteligencia artificial (ideas 9 a 16): qué está listo en el server, el locutor entre canciones y
 * lo del reproductor de video (capítulos, «¿Qué ha pasado?», quién sale y versión mejorada).
 * Igual que el iPhone (IaServicios.swift y VideoPlayerView.swift). Si el administrador no configuró el proveedor
 * de IA (o la voz, o el servicio de caras), los botones no salen.
 */
object IaExtras {
    var f by mutableStateOf(Api.IaFunciones())
        private set

    suspend fun refresh(api: Api) { runCatching { api.iaFunciones() }.onSuccess { f = it } }

    suspend fun setLocutor(api: Api, on: Boolean) { f = f.copy(locutorActivo = api.setLocutor(on)) }
}

/** Locutor: una presentación corta (artista, un dato y la hora) que suena entre una canción y la otra. */
object Locutor {
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val clips = mutableMapOf<String, Api.LocutorClip>()
    private val usados = mutableSetOf<String>()
    private val pedidos = mutableMapOf<String, Long>()
    private var voz: MediaPlayer? = null
    private var hablando: String? = null
    private var app: Context? = null
    private var p: ExoPlayer? = null
    private val activo get() = IaExtras.f.locutor && IaExtras.f.locutorActivo && Jam.code == null // en Escuchar juntos retrasaría a este aparato

    private val poll = object : Runnable {
        override fun run() { preparar(); main.postDelayed(this, 3000) }
    }

    fun attach(ctx: Context, player: ExoPlayer) {
        app = ctx.applicationContext
        p = player
        player.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) mediaItem?.let { alEmpezar(it) } else callar()
            }
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying && hablando != null) callar() // la persona le dio play: se calla
            }
        })
        main.removeCallbacks(poll)
        main.post(poll)
    }

    private fun esCancion(m: androidx.media3.common.MediaItem?): Boolean {
        val uri = m?.localConfiguration?.uri?.toString().orEmpty()
        return m != null && m.mediaMetadata.extras?.getBoolean("radio") != true && !Listen.isListen(m) && "/radio/" !in uri && "/karaoke/" !in uri
    }

    /** Las canciones que siguen (la próxima y dos más), en el orden en que van a sonar. */
    private fun siguientes(p: ExoPlayer): List<String> {
        val out = mutableListOf<String>()
        var i = p.nextMediaItemIndex
        while (i != C.INDEX_UNSET && out.size < 3) {
            val m = p.getMediaItemAt(i)
            if (esCancion(m)) out += m.mediaId
            i = p.currentTimeline.getNextWindowIndex(i, p.repeatMode, p.shuffleModeEnabled)
            if (i == p.currentMediaItemIndex) break
        }
        return out
    }

    /** ¿La siguiente tiene presentación lista? (Entonces el crossfade no se hace.) */
    fun tieneClipSiguiente(): Boolean {
        val p = p ?: return false
        val i = p.nextMediaItemIndex
        if (i == C.INDEX_UNSET) return false
        return tieneClip(p.getMediaItemAt(i).mediaId)
    }

    private fun tieneClip(id: String): Boolean = activo && clips[id]?.let { it.listo && it.url != null } == true && id !in usados

    private fun preparar() {
        val p = p ?: return
        val ctx = app ?: return
        if (!activo || !p.isPlaying || hablando != null || !esCancion(p.currentMediaItem)) return
        val actual = p.currentMediaItem?.mediaId ?: return
        val ids = siguientes(p)
        if (ids.isEmpty() || ids.all { clips[it]?.listo == true }) return
        val key = actual + ":" + ids.joinToString(",")
        val now = System.currentTimeMillis()
        if (now - (pedidos[key] ?: 0L) < 15_000) return
        pedidos[key] = now
        val api = Prefs(ctx).api()
        scope.launch { runCatching { api.locutorClips(ids, actual) }.onSuccess { clips.putAll(it) } }
    }

    private fun alEmpezar(m: androidx.media3.common.MediaItem) {
        val p = p ?: return
        val ctx = app ?: return
        val id = m.mediaId
        if (!tieneClip(id) || p.repeatMode == Player.REPEAT_MODE_ONE) return
        val url = clips[id]?.url ?: return
        usados += id
        hablando = id
        p.pause()
        val api = Prefs(ctx).api()
        val mp = MediaPlayer()
        voz?.release()
        voz = mp
        val seguir = {
            if (hablando == id) {
                hablando = null
                mp.release()
                if (voz === mp) voz = null
                p.play()
            }
        }
        runCatching {
            mp.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            mp.setDataSource(api.withToken(api.baseUrl + url))
            mp.setOnPreparedListener { it.start() }
            mp.setOnCompletionListener { seguir() }
            mp.setOnErrorListener { _, _, _ -> seguir(); true }
            mp.prepareAsync()
        }.onFailure { seguir() }
        main.postDelayed({ seguir() }, 60_000) // por si el clip se queda pegado
    }

    /** La persona tocó otra cosa: el locutor se calla. */
    fun callar() {
        if (hablando == null) return
        hablando = null
        runCatching { voz?.stop() }
        voz?.release()
        voz = null
    }
}

/** Lo del reproductor de video: capítulos en la barra, el panel de pausa y la versión mejorada. */
@OptIn(UnstableApi::class)
class IaExtrasPlayer(
    private val activity: android.app.Activity,
    private val player: ExoPlayer,
    private val view: PlayerView,
    private val root: FrameLayout,
    private val prefs: Prefs,
    /** Pide al reproductor cambiar a la versión mejorada (true) apenas se sabe que está lista. */
    private val onMejorada: () -> Unit,
) {
    companion object {
        /** Videos que tienen versión «Mejorada» lista en el server. */
        val mejoradas = mutableSetOf<String>()
        fun recordarMejorada(ctx: Context, on: Boolean) = ctx.getSharedPreferences("ticovibes", Context.MODE_PRIVATE).edit().putBoolean("calidadMejorada", on).apply()
        fun quiereMejorada(ctx: Context) = ctx.getSharedPreferences("ticovibes", Context.MODE_PRIVATE).getBoolean("calidadMejorada", false)
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val info = mutableMapOf<String, Api.IaVideoInfo>()
    private val density = activity.resources.displayMetrics.density
    private fun dp(v: Int) = (v * density).toInt()
    private val api get() = prefs.api()
    private val currentId get() = player.currentMediaItem?.mediaId

    private val panel = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        background = GradientDrawable().apply { setColor(0x99000000.toInt()); cornerRadius = 8 * density }
        setPadding(dp(12), dp(10), dp(12), dp(10))
        visibility = View.GONE
    }

    private fun boton(text: String, onClick: () -> Unit) = Button(activity).apply {
        this.text = text
        isAllCaps = false
        textSize = 15f
        setTextColor(Color.WHITE)
        background = GradientDrawable().apply { setColor(0xC0141414.toInt()); cornerRadius = 6 * density; setStroke(dp(1), 0xCCFFFFFF.toInt()) }
        setPadding(dp(16), dp(8), dp(16), dp(8))
        isFocusable = true
        setOnClickListener { onClick() }
    }

    fun attach() {
        root.addView(panel, FrameLayout.LayoutParams(dp(320), FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.START)
            .apply { setMargins(dp(16), dp(72), dp(16), dp(16)) })
        player.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
                panel.visibility = View.GONE
                view.setExtraAdGroupMarkers(null, null)
                mediaItem?.mediaId?.let { cargar(it) }
            }
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) panel.visibility = View.GONE
                else if (!player.playWhenReady && player.playbackState == Player.STATE_READY) mostrarPausa()
            }
        })
        currentId?.let { cargar(it) }
    }

    fun release() { scope.cancel() }

    fun capitulos(id: String?): List<Api.IaCapitulo> = id?.let { info[it]?.capitulos } ?: emptyList()
    fun tieneResumen(id: String?) = id?.let { info[it]?.resumen } == true

    private fun cargar(id: String) {
        if (Downloads.localFile(id) != null || Route.away) return
        info[id]?.let { marcas(id); return }
        scope.launch {
            runCatching { api.iaVideo(id) }.onSuccess { x ->
                info[id] = x
                if (x.mejorada) mejoradas += id
                if (currentId == id) {
                    marcas(id)
                    if (x.mejorada && quiereMejorada(activity)) onMejorada()
                }
            }
        }
    }

    /** Rayitas en la barra donde empieza cada capítulo (se usan las marcas de la barra de ExoPlayer). */
    private fun marcas(id: String) {
        val caps = capitulos(id).drop(1)
        view.setExtraAdGroupMarkers(caps.map { (it.t * 1000).toLong() }.toLongArray(), BooleanArray(caps.size))
    }

    fun mostrarCapitulos() {
        val caps = capitulos(currentId)
        if (caps.isEmpty()) return
        AlertDialog.Builder(activity)
            .setTitle("Capítulos")
            .setItems(caps.map { "${iaTiempo(it.t)} · ${it.titulo}" }.toTypedArray()) { d, which -> d.dismiss(); player.seekTo((caps[which].t * 1000).toLong()) }
            .setNegativeButton("Cerrar", null)
            .show()
    }

    /** ¿Qué ha pasado hasta aquí? Sin adelantar nada: solo con lo que ya vio. */
    fun mostrarResumen() {
        val id = currentId ?: return
        val t = player.currentPosition / 1000.0
        val d = AlertDialog.Builder(activity)
            .setTitle("¿Qué ha pasado hasta aquí?")
            .setMessage("Pensando… (en el mini PC puede tardar un minuto)")
            .setPositiveButton("Listo", null)
            .show()
        scope.launch {
            runCatching { api.iaResumen(id, t) }
                .onSuccess { r -> d.setMessage(r.texto + "\n\nSin adelantar nada: solo con lo que has visto" + (r.hasta?.let { " (hasta $it)" } ?: "") + ".") }
                .onFailure { d.setMessage(it.message ?: "No se pudo hacer el resumen.") }
        }
    }

    private fun mostrarPausa() {
        val id = currentId ?: return
        val x = info[id] ?: return
        val t = player.currentPosition / 1000.0
        panel.removeAllViews()
        capitulos(id).lastOrNull { it.t <= t }?.let { c ->
            panel.addView(TextView(activity).apply { text = "Capítulo: ${c.titulo}"; setTextColor(0xD9FFFFFF.toInt()); textSize = 13f })
        }
        if (x.resumen) panel.addView(boton("¿Qué ha pasado hasta aquí?") { mostrarResumen() },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(6) })
        if (x.caras) {
            val msg = TextView(activity).apply { text = "Buscando quién sale…"; setTextColor(0xCCFFFFFF.toInt()); textSize = 13f }
            panel.addView(msg)
            scope.launch {
                val r = runCatching { api.iaCaras(id, t) }.getOrNull() ?: run { msg.visibility = View.GONE; return@launch }
                msg.text = when {
                    !r.revisado -> "Este video todavía no se ha revisado (se hace de noche)."
                    r.personas.isEmpty() -> "No se reconoce a nadie del reparto en esta parte."
                    else -> "En pantalla:"
                }
                r.personas.forEach { p -> panel.addView(filaPersona(p)) }
            }
        }
        if (panel.childCount > 0) panel.visibility = View.VISIBLE
    }

    private fun filaPersona(p: Api.IaPersona): View = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, dp(6), 0, 0)
        val img = ImageView(activity).apply { scaleType = ImageView.ScaleType.CENTER_CROP; setBackgroundColor(0x33FFFFFF) }
        addView(img, LinearLayout.LayoutParams(dp(36), dp(36)))
        addView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(8), 0, 0, 0)
            addView(TextView(activity).apply { text = p.nombre; setTextColor(Color.WHITE); textSize = 15f; setTypeface(typeface, Typeface.BOLD) })
            p.personaje?.let { r -> addView(TextView(activity).apply { text = r; setTextColor(0xCCFFFFFF.toInt()); textSize = 12f }) }
        })
        p.foto?.let { path ->
            val a = api
            scope.launch {
                val bmp = withContext(Dispatchers.IO) {
                    runCatching { java.net.URL(a.withToken(a.baseUrl + path)).openStream().use { BitmapFactory.decodeStream(it) } }.getOrNull()
                }
                if (bmp != null) img.setImageBitmap(bmp)
            }
        }
    }
}

fun iaTiempo(s: Double): String {
    val t = s.toLong()
    val h = t / 3600; val m = (t % 3600) / 60; val sec = t % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, sec) else "%d:%02d".format(m, sec)
}
