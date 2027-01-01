package cr.ticovibes.app

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.media3.common.Player
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.catalogDetail
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import cr.ticovibes.app.ui.queueFor
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Recibe órdenes de Siri y Alexa ("pon Shrek en la Sala") y de mis otros aparatos (Aparatos.kt) desde el servidor.
 * El servidor manda Server-Sent Events en GET /api/remote/events?aparato=<id>&nombre=<Nombre>[&device=<Nombre para Siri>]:
 *   {action:"hello"}, {action:"play", id, title, t, queue?}, {action:"pause"|"resume"|"stop"|"next"|"previous"},
 *   y de Mis aparatos: seek, volume, jump, add, grupo.
 * Funciona mientras la app está abierta (o en segundo plano, si el sistema no la cierra).
 */
object RemoteControl {
    private const val TAG = "TicoRemote"
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var thread: Thread? = null
    @Volatile private var conn: HttpURLConnection? = null
    @Volatile private var generation = 0
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var pendingPlay: Job? = null

    /** Biblioteca actual (la pone MainActivity) para armar la cola al recibir "play". */
    @Volatile var library: Library? = null
    /** Reproductor abierto (lo pone PlayerActivity). */
    @Volatile var player: Player? = null
    @Volatile var playerActivity: PlayerActivity? = null

    /** Arranca (o reinicia) la conexión con el nombre guardado en Ajustes. */
    fun start(context: Context) {
        val app = context.applicationContext
        val prefs = Prefs(app)
        val name = prefs.deviceName.trim()
        stop()
        // Siempre se conecta (Mis aparatos); con nombre, además lo ven Siri y Alexa.
        if (!prefs.isConfigured) return
        Aparatos.start(app)
        val gen = ++generation
        thread = Thread({ loop(app, prefs, name, gen) }, "ticovibes-remote").apply { isDaemon = true; start() }
    }

    fun stop() {
        generation++
        main.post { pendingPlay?.cancel(); pendingPlay = null }
        runCatching { conn?.disconnect() }
        thread?.interrupt()
        thread = null
    }

    private fun loop(app: Context, prefs: Prefs, name: String, gen: Int) {
        var backoff = 2_000L
        while (gen == generation) {
            try {
                val api = prefs.api()
                val c = URL(api.eventsUrl(Aparatos.id(app), Aparatos.name(app), Aparatos.kind(), name.ifEmpty { null }))
                    .openConnection() as HttpURLConnection
                conn = c
                c.connectTimeout = 8_000
                c.readTimeout = 70_000 // el servidor manda un ping cada 25 s
                c.setRequestProperty("Accept", "text/event-stream")
                api.authHeader?.let { c.setRequestProperty("Authorization", it) }
                if (c.responseCode == 404) {
                    Log.w(TAG, "El servidor no tiene control por voz todavía")
                    sleep(60_000); continue
                }
                c.inputStream.bufferedReader().use { r ->
                    backoff = 2_000L
                    val data = StringBuilder()
                    while (gen == generation) {
                        val line = r.readLine() ?: break
                        when {
                            line.startsWith("data:") -> data.append(line.removePrefix("data:").trim())
                            line.isEmpty() && data.isNotEmpty() -> { handle(app, data.toString(), gen); data.clear() }
                        }
                    }
                }
            } catch (e: Exception) {
                if (gen != generation) return
                Log.d(TAG, "Conexión perdida: ${e.message}")
            } finally {
                runCatching { conn?.disconnect() }
            }
            sleep(backoff)
            backoff = (backoff * 2).coerceAtMost(60_000)
        }
    }

    private fun sleep(ms: Long) = try { Thread.sleep(ms) } catch (_: InterruptedException) {}

    private fun handle(app: Context, json: String, gen: Int) {
        val msg = runCatching { JSONObject(json) }.getOrNull() ?: return
        main.post {
            if (gen != generation) return@post
            // Primero Mis aparatos y los grupos; lo demás (Siri y Alexa) como siempre.
            if (Aparatos.handle(app, msg)) return@post
            val p = player ?: MusicService.instance
            when (msg.optString("action")) {
                "play" -> play(app, msg.optString("id"), msg.optLong("t", 0L))
                "pause" -> { pendingPlay?.cancel(); p?.pause() }
                "resume" -> p?.play()
                "stop" -> { pendingPlay?.cancel(); MusicService.pause(); playerActivity?.finish() }
                "next" -> p?.seekToNextMediaItem()
                "previous" -> p?.seekToPreviousMediaItem()
            }
        }
    }

    private fun play(app: Context, id: String, t: Long) {
        pendingPlay?.cancel()
        val gen = generation
        val prefs = Prefs(app)
        val account = prefs.userId
        val api = prefs.api()
        pendingPlay = scope.launch {
            try {
                val local = library
                val cached = local?.byId(id)
                val selected = cached ?: api.catalogDetail(id, false).byId(id) ?: return@launch
                val source = if (cached != null) local else if (selected.isEpisode && selected.seriesKey != null)
                    api.catalogDetail(selected.seriesKey, true) else null
                val item = source?.byId(id) ?: selected
                val queue = source?.let { queueFor(it, item) } ?: listOf(item)
                // La consulta puede terminar después de cambiar perfil, servidor o ruta.
                val now = Prefs(app)
                if (gen != generation || now.userId != account || now.api().baseUrl != api.baseUrl ||
                    now.api().authHeader != api.authHeader) return@launch
                val intent = PlayerActivity.intent(app, queue, queue.indexOf(item).coerceAtLeast(0), resume = true)
                    .putExtra(PlayerActivity.EXTRA_START_SECONDS, t)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                playerActivity?.finish()
                if (!item.isAudio) MusicService.pause()
                app.startActivity(intent)
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (e: Exception) {
                Log.w(TAG, "No se pudo resolver la orden de reproducción", e)
            }
        }
    }
}
