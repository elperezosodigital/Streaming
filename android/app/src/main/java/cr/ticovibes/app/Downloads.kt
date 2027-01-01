package cr.ticovibes.app

import cr.ticovibes.app.data.loadShow
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.StatFs
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL

/** Una descarga: el archivo, su estado y los datos del video o canción para verlo sin conexión. */
data class Download(
    val id: String,
    val item: JSONObject,          // mismo formato que /api/library
    val quality: String,           // original|1080|720|480 (música: "audio")
    val state: String,             // queued | preparing | downloading | done | error
    val progress: Float = 0f,      // 0..1
    val bytes: Long = 0,
    val error: String? = null,
    val userId: String = "",
    val addedAt: Long = System.currentTimeMillis(),
) {
    val title: String get() = item.optString("title")
    val isAudio get() = item.optString("kind") == "audio"
    val isDone get() = state == "done"

    fun toJson(): JSONObject = JSONObject().put("id", id).put("item", item).put("quality", quality).put("state", state)
        .put("progress", progress.toDouble()).put("bytes", bytes).put("error", error ?: "").put("userId", userId).put("addedAt", addedAt)

    companion object {
        fun fromJson(o: JSONObject) = Download(
            o.getString("id"), o.getJSONObject("item"), o.optString("quality", "original"), o.optString("state", "queued"),
            o.optDouble("progress", 0.0).toFloat(), o.optLong("bytes"), o.optString("error").ifBlank { null },
            o.optString("userId"), o.optLong("addedAt"),
        )
    }
}

/**
 * Descargas sin conexión (celular y tablet; en Fire TV también funciona).
 * Música: se baja directo de /stream/:id. Video: el servidor prepara un MP4 (POST /api/download/:id?q=),
 * la app consulta /api/download/:id/status y después baja /download/:id?q= con Range (se puede reanudar).
 */
object Downloads {
    var list by mutableStateOf<List<Download>>(emptyList())
        private set
    private var loaded = false
    private lateinit var dir: File
    private var app: Context? = null
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    /** Cuántas veces seguidas se ha reintentado sin que nada baje: alarga la espera (20 s, 1 min, 3 min, 10 min, 15 min). */
    private var rounds = 0
    private val retryDelays = longArrayOf(20_000, 60_000, 180_000, 600_000, 900_000)
    private var retryPending = false
    private val retryTask = Runnable { retryPending = false; app?.let { retryFailed(it) } }

    fun init(context: Context) {
        if (loaded) return
        app = context.applicationContext
        val base = context.getExternalFilesDir(null) ?: context.filesDir
        dir = File(base, "descargas").apply { mkdirs() }
        list = runCatching {
            val arr = JSONArray(File(dir, "descargas.json").readText())
            (0 until arr.length()).map { Download.fromJson(arr.getJSONObject(it)) }
                .map { if (it.state == "preparing" || it.state == "downloading") it.copy(state = "queued") else it }
        }.getOrDefault(emptyList())
        loaded = true
        watchNetwork()
    }

    /** Al volver la conexión (o cambiar de wifi a datos), reintentar enseguida lo que falló. */
    private fun watchNetwork() {
        if (Build.VERSION.SDK_INT < 24) return
        val cm = app?.getSystemService(ConnectivityManager::class.java) ?: return
        runCatching {
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    main.post { rounds = 0; main.removeCallbacks(retryTask); retryPending = true; main.postDelayed(retryTask, 3_000) }
                }
            })
        }
    }

    /**
     * Las descargas que fallaron vuelven solas a la cola (se reanudan donde quedaron).
     * Se llama al abrir la app, al volver la conexión y un rato después de cada fallo.
     */
    fun retryFailed(context: Context) {
        init(context)
        main.removeCallbacks(retryTask)
        retryPending = false
        if (list.none { it.state == "error" || it.state == "queued" }) return
        synchronized(this) {
            list = list.map { if (it.state == "error") it.copy(state = "queued") else it }
            save()
        }
        // Con la app en segundo plano Android puede no dejar arrancar el servicio: se intenta al volver.
        runCatching { ContextCompat.startForegroundService(context, Intent(context, DownloadService::class.java)) }
    }

    /** Una descarga falló: queda marcada y se programa otro intento. */
    fun failed(id: String, message: String) {
        update(id) { it.copy(state = "error", error = message) }
        main.post {
            if (retryPending) return@post // un álbum que falla entero cuenta como un solo intento
            val wait = retryDelays[rounds.coerceAtMost(retryDelays.size - 1)]
            rounds++
            retryPending = true
            main.postDelayed(retryTask, wait)
        }
    }

    /** Algo bajó bien: la próxima falla se reintenta pronto otra vez. */
    fun succeeded() { main.post { rounds = 0 } }

    @Synchronized private fun save() {
        val arr = JSONArray(); list.forEach { arr.put(it.toJson()) }
        val tmp = File(dir, "descargas.json.tmp"); tmp.writeText(arr.toString()); tmp.renameTo(File(dir, "descargas.json"))
    }

    @Synchronized fun update(id: String, persist: Boolean = true, f: (Download) -> Download) {
        list = list.map { if (it.id == id) f(it) else it }
        if (persist) save()
    }

    fun get(id: String) = list.firstOrNull { it.id == id }
    fun mediaFile(id: String) = File(dir, "$id.media")
    fun posterFile(id: String) = File(dir, "$id.poster")
    fun subFile(id: String, n: Int) = File(dir, "$id.sub$n.vtt")

    /** Archivo listo para reproducir sin conexión, o null. */
    fun localFile(id: String): File? = get(id)?.takeIf { it.isDone }?.let { mediaFile(id) }?.takeIf { it.exists() }

    fun enqueue(context: Context, item: MediaItem, quality: String) {
        init(context)
        if (get(item.id)?.let { it.state != "error" } == true) return
        val d = Download(item.id, item.toJson(), if (item.isAudio) "audio" else quality, "queued", userId = Prefs(context).userId)
        synchronized(this) { list = list.filter { it.id != item.id } + d; save() }
        ContextCompat.startForegroundService(context, Intent(context, DownloadService::class.java))
    }

    /**
     * Descargas inteligentes: se terminó de ver un episodio descargado. Se borra y se baja el siguiente de la
     * serie en la misma calidad (si hay uno y no está ya en el aparato). Igual que en el iPhone.
     */
    fun episodeFinished(context: Context, id: String) {
        init(context)
        if (!Prefs(context).smartDownloads) return
        val d = get(id)?.takeIf { it.isDone } ?: return
        val item = runCatching { MediaItem.fromJson(d.item) }.getOrNull()?.takeIf { it.isEpisode } ?: return
        val series = item.seriesKey ?: return
        delete(id)
        pendingNext(context) { it.put(id, JSONObject().put("show", series).put("q", d.quality).put("user", Prefs(context).userId)) }
        downloadPendingNext(context)
    }

    /** Episodios terminados cuyo siguiente falta pedir. Se guarda por si se terminó de ver sin conexión. */
    private fun pendingNext(context: Context, edit: ((JSONObject) -> Unit)? = null): JSONObject = synchronized(this) {
        val sp = context.applicationContext.getSharedPreferences("descargas", Context.MODE_PRIVATE)
        val o = runCatching { JSONObject(sp.getString("pendientes", null) ?: "{}") }.getOrDefault(JSONObject())
        if (edit != null) { edit(o); sp.edit().putString("pendientes", o.toString()).apply() }
        o
    }

    /** Con el arranque liviano la serie puede no estar cargada: se pide y, si no hay red, se intenta en la próxima carga. */
    fun downloadPendingNext(context: Context) {
        init(context)
        val ctx = context.applicationContext
        val waiting = pendingNext(ctx)
        if (waiting.length() == 0 || cr.ticovibes.app.data.Route.away) return // fuera de casa no hay series
        val prefs = Prefs(ctx)
        val api = prefs.api()
        val user = prefs.userId
        scope.launch {
            for (id in waiting.keys().asSequence().toList()) {
                val w = waiting.optJSONObject(id) ?: continue
                if (w.optString("user") != user) continue // es de otra persona de este aparato
                val show = try { api.loadShow(RemoteControl.library?.takeIf { it.catalogOnly || it.series.containsKey(w.optString("show")) }, w.optString("show")) }
                    catch (e: kotlinx.coroutines.CancellationException) { throw e }
                    catch (_: cr.ticovibes.app.data.NotFoundException) { null } // la serie ya no está
                    catch (_: Exception) { continue }
                var mine = false
                pendingNext(ctx) { mine = it.remove(id) != null }
                if (!mine || show == null || Prefs(ctx).userId != user) continue // otra llamada ya lo hizo
                val at = show.episodes.indexOfFirst { it.id == id }
                val next = if (at >= 0) show.episodes.getOrNull(at + 1) else null
                if (next != null && get(next.id) == null) enqueue(ctx, next, w.optString("q", "original"))
            }
        }
    }

    fun delete(id: String) {
        DownloadService.cancel(id)
        dir.listFiles { f -> f.name.startsWith("$id.") }?.forEach { it.delete() }
        synchronized(this) { list = list.filter { it.id != id }; save() }
    }

    fun deleteAll() { list.map { it.id }.forEach { delete(it) } }

    fun usedBytes(): Long = dir.listFiles()?.sumOf { it.length() } ?: 0L
    fun freeBytes(): Long = runCatching { StatFs(dir.path).availableBytes }.getOrDefault(0L)

    /** Biblioteca armada solo con lo descargado, para cuando no hay conexión. */
    fun offlineLibrary(userId: String): Library {
        val arr = JSONArray()
        list.filter { it.isDone && (it.userId.isEmpty() || it.userId == userId) }.forEach { d ->
            val o = JSONObject(d.item.toString())
            if (posterFile(d.id).exists()) o.put("poster", "file://" + posterFile(d.id).absolutePath)
            arr.put(o)
        }
        return Library.fromJson(JSONObject().put("items", arr))
    }
}

/** Servicio que baja la cola en segundo plano, con una notificación de progreso. */
class DownloadService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var worker: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    @Volatile private var lastStart = 0

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStart = startId
        Downloads.init(this)
        startInForeground("Preparando descargas…", 0)
        if (worker?.isActive != true) worker = scope.launch { runQueue() }
        return START_STICKY
    }

    private fun startInForeground(text: String, percent: Int) {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(NotificationChannel(CHANNEL, "Descargas", NotificationManager.IMPORTANCE_LOW))
        val n: Notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("TicoVibes")
            .setContentText(text)
            .setProgress(100, percent, percent == 0)
            .setOngoing(true)
            .setSilent(true)
            .build()
        ServiceCompat.startForeground(this, NOTIF, n,
            if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0)
    }

    private suspend fun runQueue() {
        while (scope.isActive) {
            val start = lastStart
            while (scope.isActive) {
                val next = Downloads.list.firstOrNull { it.state == "queued" } ?: break
                current = next.id
                try {
                    process(next)
                } catch (e: CancelledException) {
                    // borrada mientras bajaba
                } catch (e: Exception) {
                    if (Downloads.get(next.id) != null) Downloads.failed(next.id, e.message ?: "Error al descargar")
                }
                current = null
            }
            // Si mientras tanto alguien pidió otra descarga (o un reintento), seguir con la cola.
            if (stopSelfResult(start)) break
        }
    }

    private suspend fun process(d: Download) {
        val api = Prefs(this).api()
        val item = d.item
        // Póster y subtítulos para verlo sin conexión.
        runCatching { fetch(api.baseUrl + "/art/${d.id}", Downloads.posterFile(d.id), api.headers, d.id, null) }
        val subs = item.optJSONArray("subtitles")
        if (subs != null) for (n in 0 until subs.length()) runCatching { fetch(api.subtitleUrl(d.id, n), Downloads.subFile(d.id, n), api.headers, d.id, null) }

        val url = if (d.isAudio) {
            val stereo = !AudioSupport.canPlay(this, item.optString("audioCodec").ifBlank { null })
            api.baseUrl + "/stream/${d.id}" + if (stereo) "?stereo=1" else ""
        } else {
            // El servidor prepara el MP4; mientras tanto se muestra "Preparando".
            Downloads.update(d.id) { it.copy(state = "preparing", progress = 0f, error = null) }
            api.downloadStartBlocking(d.id, d.quality)?.let { throw Exception(it) }
            while (true) {
                checkCancelled(d.id)
                val st = api.downloadStatusBlocking(d.id, d.quality)
                if (st.error != null) throw Exception(st.error)
                if (st.ready) break
                val p = (if (st.progress > 1) st.progress / 100 else st.progress).toFloat()
                Downloads.update(d.id, persist = false) { it.copy(progress = p) }
                startInForeground("Preparando ${d.title} en el servidor…", (p * 100).toInt().coerceAtLeast(1))
                delay(3000)
            }
            api.downloadFileUrl(d.id, d.quality)
        }
        Downloads.update(d.id) { it.copy(state = "downloading", progress = 0f) }
        val part = File(Downloads.mediaFile(d.id).path + ".part")
        fetch(url, part, api.headers, d.id) { done, total ->
            val p = if (total > 0) done.toFloat() / total else 0f
            Downloads.update(d.id, persist = false) { it.copy(progress = p, bytes = done) }
            startInForeground("Descargando ${d.title}", (p * 100).toInt().coerceAtLeast(1))
        }
        part.renameTo(Downloads.mediaFile(d.id))
        Downloads.update(d.id) { it.copy(state = "done", progress = 1f, bytes = Downloads.mediaFile(d.id).length()) }
        Downloads.succeeded()
    }

    /** Baja una URL a un archivo, reanudando con Range si ya había una parte. */
    private fun fetch(url: String, out: File, headers: Map<String, String>, id: String, onProgress: ((Long, Long) -> Unit)?) {
        val have = if (onProgress != null && out.exists()) out.length() else 0L
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 10_000
            conn.readTimeout = 60_000
            headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
            if (have > 0) conn.setRequestProperty("Range", "bytes=$have-")
            val code = conn.responseCode
            if (code == 403 || code >= 400) {
                val msg = runCatching { JSONObject(conn.errorStream.bufferedReader().readText()).optString("error") }.getOrNull()
                throw Exception(msg?.ifBlank { null } ?: "El servidor respondió $code")
            }
            val resume = code == 206
            val total = (if (resume) have else 0L) + conn.contentLengthLong.coerceAtLeast(0)
            RandomAccessFile(out, "rw").use { raf ->
                if (resume) raf.seek(have) else raf.setLength(0)
                var done = if (resume) have else 0L
                var last = 0L
                val buf = ByteArray(64 * 1024)
                conn.inputStream.use { input ->
                    while (true) {
                        checkCancelled(id)
                        val n = input.read(buf)
                        if (n < 0) break
                        raf.write(buf, 0, n)
                        done += n
                        val now = System.currentTimeMillis()
                        if (onProgress != null && now - last > 700) { last = now; onProgress(done, total) }
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun checkCancelled(id: String) { if (Downloads.get(id) == null) throw CancelledException() }
    private class CancelledException : Exception()

    override fun onDestroy() { scope.coroutineContext[Job]?.cancel(); super.onDestroy() }

    companion object {
        private const val CHANNEL = "descargas"
        private const val NOTIF = 42
        @Volatile private var current: String? = null
        fun cancel(id: String) { /* el bucle de descarga ve que ya no está en la lista y se detiene */ }
    }
}
