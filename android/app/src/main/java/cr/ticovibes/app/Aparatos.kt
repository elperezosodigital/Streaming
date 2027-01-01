package cr.ticovibes.app

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.catalogDetails
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.ui.Device
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

/**
 * Mis aparatos (como Spotify Connect) y sonido sincronizado en varios cuartos, igual que en el iPhone y la web.
 *
 * Este aparato (celular o Fire TV) se reporta al servidor cada pocos segundos con lo que suena y recibe órdenes por la
 * misma conexión en vivo de Siri y Alexa (RemoteControl, /api/remote/events). Desde otro aparato se ve «Sonando en
 * <aparato>», se controla y se pasa la música. En un grupo todos tocan la misma canción a la vez: el servidor da la
 * hora y un «ancla» (a tal hora del server la canción va por tal segundo) y cada aparato se corrige solo, con un
 * poquito más o menos de velocidad o, si se fue lejos, con un salto.
 */
object Aparatos {
    var devices by mutableStateOf<List<Api.Aparato>>(emptyList())
        private set
    var groups by mutableStateOf<List<Api.Grupo>>(emptyList())
        private set
    /** El grupo que sigue este aparato (null = suena por su cuenta). */
    var group by mutableStateOf<Api.Grupo?>(null)
        private set
    var delayMs by mutableStateOf(0)
        private set
    var error by mutableStateOf<String?>(null)

    val inGroup: Boolean get() = group != null

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val main = Handler(Looper.getMainLooper())
    private var beatJob: Job? = null
    private var syncJob: Job? = null
    private var pendingPlay: Job? = null
    private var pendingGroupQueue: Job? = null
    private var awaitingGroupQueue = false
    private lateinit var app: Context
    /** Diferencia entre el reloj del server y el de este aparato (ms) y cuándo se midió. */
    private var clockOffset = 0.0
    private var clockAt = 0L
    /** Cuándo este código movió el reproductor (para no confundirlo con algo que hizo la persona). */
    private var ownActionAt = 0L
    private var lastId: String? = null
    private var lastPlaying = false
    private var lastPos = 0.0
    private var lastAt = 0L

    private fun api(): Api = Prefs(app).api()
    private fun player(): Player? = MusicService.instance

    /** Id fijo de este aparato (se guarda la primera vez). */
    fun id(ctx: Context): String {
        val sp = ctx.applicationContext.getSharedPreferences("ticovibes", Context.MODE_PRIVATE)
        sp.getString("aparatoId", null)?.let { return it }
        val chars = "abcdefghijklmnopqrstuvwxyz0123456789"
        val id = (if (Device.isTv) "tv-" else "and-") + (1..12).map { chars.random() }.joinToString("")
        sp.edit().putString("aparatoId", id).apply()
        return id
    }
    fun myId(): String = id(app)
    fun name(ctx: Context): String = Prefs(ctx).deviceName.trim().ifEmpty { if (Device.isTv) "Tele" else Build.MODEL ?: "Android" }
    fun kind(): String = if (Device.isTv) "tv" else "android"

    /** Otro aparato mío donde está sonando música ahora. */
    fun playingElsewhere(ctx: Context): Api.Aparato? {
        val me = id(ctx)
        return devices.firstOrNull { it.id != me && it.state?.playing == true && it.state?.id != null }
    }

    /** Arranca los reportes (se llama al abrir la app; si ya estaba andando no hace nada). */
    fun start(context: Context) {
        app = context.applicationContext
        if (beatJob?.isActive == true) return
        beatJob = scope.launch {
            while (isActive) {
                refresh()
                delay(if (player()?.isPlaying == true) 5_000 else 15_000)
            }
        }
    }

    /** Descarta reportes, sincronía y estado de la cuenta anterior al cambiar de perfil. */
    fun stop() {
        scope.coroutineContext.cancelChildren()
        beatJob?.cancel(); beatJob = null
        syncJob?.cancel(); syncJob = null
        pendingPlay = null
        pendingGroupQueue = null
        awaitingGroupQueue = false
        group = null
        devices = emptyList()
        groups = emptyList()
        error = null
        lastId = null
        lastPlaying = false
    }

    // ---------- Reportes y órdenes ----------

    private fun stateJson(): JSONObject {
        val p = player()
        val st = JSONObject().put("volume", SoundPrefs.volume(app).toDouble())
        val cur = p?.currentMediaItem
        val lib = RemoteControl.library
        val item = cur?.let { lib?.byId(it.mediaId) }
        if (p != null && cur != null && item?.isAudio != false) {
            // MusicService ya posee la fila reproducida; Inicio remoto puede tener solo un resumen.
            val ids = (0 until p.mediaItemCount).map { p.getMediaItemAt(it).mediaId }
                .filter { lib?.byId(it)?.isAudio != false }
            st.put("id", cur.mediaId)
                .put("title", item?.title ?: cur.mediaMetadata.title?.toString().orEmpty())
                .put("artist", item?.artist ?: cur.mediaMetadata.artist?.toString().orEmpty())
                .put("position", p.currentPosition / 1000.0).put("duration", (p.duration.takeIf { it > 0 } ?: 0L) / 1000.0)
                .put("playing", p.isPlaying).put("queue", JSONArray(ids.take(200))).put("index", ids.indexOf(cur.mediaId).coerceAtLeast(0))
        } else st.put("playing", false)
        group?.let { st.put("group", it.id) }
        return st
    }

    suspend fun heartbeat() {
        if (!::app.isInitialized || !Prefs(app).isConfigured) return
        val body = JSONObject().put("id", myId()).put("name", name(app)).put("kind", kind()).put("state", stateJson())
        val r = runCatching { withContext(Dispatchers.IO) { api().reportDevice(body) } }.getOrNull() ?: return
        delayMs = r.optInt("delayMs")
        val orders = r.optJSONArray("orders") ?: return
        for (i in 0 until orders.length()) handle(app, orders.getJSONObject(i))
    }

    /** Lista de mis aparatos y grupos (para la pantalla de Mis aparatos y la barra «Sonando en …»). */
    suspend fun refresh() {
        if (!::app.isInitialized) return
        heartbeat()
        runCatching { withContext(Dispatchers.IO) { api().aparatos(myId()) } }
            .onSuccess { devices = it.devices; groups = it.groups; error = null }
    }

    private fun items(ids: List<String>) = ids.mapNotNull { RemoteControl.library?.byId(it) }.filter { it.isAudio }

    private suspend fun resolveAudio(ids: List<String>, client: Api, user: String): List<MediaItem>? {
        val rows = client.catalogDetails(ids).filter { it.isAudio }.associateBy { it.id }
        val now = Prefs(app)
        val current = now.api()
        if (now.userId != user || current.baseUrl != client.baseUrl || current.authHeader != client.authHeader) return null
        RemoteControl.library?.memory?.remember(rows.values.toList())
        return ids.mapNotNull { rows[it] } // repeticiones de una cola explícita conservan su posición
    }

    /**
     * Una orden de otro aparato (o del grupo). Devuelve true si la atendió; si no, la atiende RemoteControl
     * (las de Siri y Alexa). Se llama en el hilo principal.
     */
    fun handle(ctx: Context, msg: JSONObject): Boolean {
        if (!::app.isInitialized) app = ctx.applicationContext
        val action = msg.optString("action")
        val g = group
        val p = player()
        when (action) {
            "play" -> {
                // Las de Siri/Alexa no traen la fila: esas las atiende RemoteControl (pueden ser películas).
                if (!msg.has("queue") && !msg.optBoolean("transfer")) return false
                val id = msg.optString("id")
                val ids = msg.optJSONArray("queue")?.let { a -> (0 until a.length()).map { a.optString(it) } }
                    ?.takeIf { it.isNotEmpty() } ?: listOf(id)
                val playRows: (List<MediaItem>) -> Unit = { list ->
                    val idx = list.indexOfFirst { it.id == id }
                    if (idx >= 0) {
                        if (group != null) leaveGroupLocally()
                        if (msg.has("volume") && !msg.isNull("volume")) SoundPrefs.setVolume(app, msg.optDouble("volume", 1.0).toFloat())
                        ownActionAt = System.currentTimeMillis()
                        MusicService.connect(app)
                        val pl = MusicService.player(app)
                        MusicService.endlessPool = null
                        pl.setMediaItems(list.map { PlayerActivity.musicItem(app, it) }, idx, (msg.optDouble("t", 0.0) * 1000).toLong())
                        pl.prepare()
                        pl.play()
                    }
                }
                pendingPlay?.cancel()
                val cached = items(ids)
                if (cached.size == ids.size) playRows(cached)
                else {
                    val client = api()
                    val user = Prefs(app).userId
                    pendingPlay = scope.launch {
                        try { resolveAudio(ids, client, user)?.let(playRows) }
                        catch (cancel: CancellationException) { throw cancel }
                        catch (e: Exception) { error = e.message }
                    }
                }
            }
            "pause", "resume", "next", "previous" -> {
                if (action == "pause") pendingPlay?.cancel()
                // En un grupo la orden es para todos; si no, RemoteControl (que también sabe pausar un video).
                if (g == null) { scope.launch { delay(300); heartbeat() }; return false }
                groupCommand(g.id, JSONObject().put("action", action))
            }
            "seek" -> {
                val t = msg.optDouble("t", 0.0)
                if (g != null) groupCommand(g.id, JSONObject().put("action", "seek").put("t", t)) else p?.seekTo((t * 1000).toLong())
            }
            "volume" -> SoundPrefs.setVolume(app, msg.optDouble("v", 1.0).toFloat())
            "jump" -> {
                val i = msg.optInt("index", -1)
                if (g != null) groupCommand(g.id, JSONObject().put("action", "jump").put("index", i))
                else if (p != null && i in 0 until p.mediaItemCount) p.seekTo(i, 0)
            }
            "add" -> {
                val a = msg.optJSONArray("ids") ?: JSONArray()
                val ids = (0 until a.length()).map { a.optString(it) }
                val addRows: (List<MediaItem>) -> Unit = { list ->
                    if (msg.optBoolean("next")) MusicService.playNext(app, list) else MusicService.addToQueue(app, list)
                }
                val cached = items(ids)
                if (cached.size == ids.size && pendingPlay?.isActive != true) addRows(cached)
                else {
                    val client = api()
                    val user = Prefs(app).userId
                    val before = pendingPlay
                    scope.launch {
                        try {
                            before?.join() // la orden de agregar sigue a la de reproducir
                            resolveAudio(ids, client, user)?.let(addRows)
                        } catch (cancel: CancellationException) { throw cancel }
                        catch (e: Exception) { error = e.message }
                    }
                }
            }
            "stop" -> {
                pendingPlay?.cancel()
                // Se pasó la música a otro aparato (o lo pidió Siri/Alexa): RemoteControl cierra lo demás.
                if (g != null) leaveGroupLocally()
                if (!msg.optBoolean("transfer")) return false
                ownActionAt = System.currentTimeMillis()
                MusicService.pause()
            }
            "grupo" -> {
                pendingPlay?.cancel()
                val gj = msg.optJSONObject("group")
                val ng = gj?.let { api().grupo(it) }
                if (ng != null && ng.members.any { it.id == myId() }) follow(ng)
                else if (msg.isNull("left") || msg.optString("left") == group?.id) leaveGroupLocally()
                scope.launch { refresh() }
            }
            else -> return false
        }
        scope.launch { heartbeat() }
        return true
    }

    // ---------- Controlar otro aparato ----------

    fun command(device: Api.Aparato, body: JSONObject) {
        body.put("from", name(app))
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().deviceCommand(device.id, body) } }.onFailure { error = it.message }
            delay(400)
            refresh()
        }
    }

    /** Pasa la música de un aparato a otro (con la fila y el segundo). */
    fun transfer(from: String, to: String) {
        scope.launch {
            if (from == myId()) heartbeat()
            runCatching { withContext(Dispatchers.IO) { api().transfer(from, to) } }.onFailure { error = it.message }
            delay(800)
            refresh()
        }
    }

    fun setDelay(ms: Int) {
        delayMs = ms
        scope.launch { runCatching { withContext(Dispatchers.IO) { api().setDelay(myId(), ms) } } }
    }

    // ---------- Grupos ----------

    fun createGroup(name: String, members: List<String>) {
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().createGroup(name, members) } }.onFailure { error = it.message }
            refresh()
        }
    }

    fun deleteGroup(g: Api.Grupo) {
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().deleteGroup(g.id) } }
            if (group?.id == g.id) leaveGroupLocally()
            refresh()
        }
    }

    /** Pone en el grupo lo que suena en este aparato (o sigue con lo que el grupo tenía). */
    fun playHere(g: Api.Grupo) {
        val body = localQueueBody() ?: JSONObject().put("action", "resume")
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().groupCommand(g.id, body) } }
                .onSuccess { follow(it) }.onFailure { error = it.message }
        }
    }

    fun groupAction(g: Api.Grupo, action: String) = groupCommand(g.id, JSONObject().put("action", action))

    private fun groupCommand(id: String, body: JSONObject) {
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().groupCommand(id, body) } }
                .onSuccess { if (group?.id == it.id) follow(it) else refresh() }.onFailure { error = it.message }
        }
    }

    private fun localQueueBody(): JSONObject? {
        val p = player() ?: return null
        val lib = RemoteControl.library
        val cur = p.currentMediaItem?.mediaId?.takeIf { lib?.byId(it)?.isAudio != false } ?: return null
        val ids = (0 until p.mediaItemCount).map { p.getMediaItemAt(it).mediaId }
            .filter { lib?.byId(it)?.isAudio != false }
        return JSONObject().put("action", "load").put("queue", JSONArray(ids)).put("index", ids.indexOf(cur).coerceAtLeast(0)).put("t", p.currentPosition / 1000.0)
    }

    // ---------- Sincronizado ----------

    private fun serverNow() = System.currentTimeMillis() + clockOffset

    /** Mide la diferencia con el reloj del server: 6 idas y vueltas, se queda con la más rápida (la más exacta). */
    private suspend fun measureClock() {
        var best: Pair<Double, Double>? = null
        repeat(6) {
            val m = withContext(Dispatchers.IO) { api().serverClock() }
            if (m != null && (best == null || m.second < best!!.second)) best = m
            delay(80)
        }
        best?.let { clockOffset = it.first; clockAt = System.currentTimeMillis() }
    }

    private fun follow(g: Api.Grupo) {
        val first = group?.id != g.id
        val sameQueue = group?.id == g.id && group?.current == g.current && group?.queue == g.queue
        group = g
        if (!sameQueue) { pendingGroupQueue?.cancel(); pendingGroupQueue = null }
        MusicService.connect(app)
        val p = MusicService.player(app)
        p.pauseAtEndOfMediaItems = true // al terminar cada canción se avisa al grupo (no sigue sola)
        val cur = g.current
        awaitingGroupQueue = cur != null && p.currentMediaItem?.mediaId != cur
        if (awaitingGroupQueue) {
            val loadRows: (List<MediaItem>) -> Unit = { list ->
                val idx = list.indexOfFirst { it.id == cur }
                if (idx >= 0 && group?.id == g.id && group?.current == cur && group?.queue == g.queue &&
                    p.currentMediaItem?.mediaId != cur) {
                    ownActionAt = System.currentTimeMillis()
                    MusicService.endlessPool = null
                    p.setMediaItems(list.map { PlayerActivity.musicItem(app, it) }, idx, 0)
                    p.prepare()
                    p.playWhenReady = false
                    awaitingGroupQueue = false
                    rememberLocal()
                }
            }
            val cached = items(g.queue)
            if (cached.size == g.queue.size) loadRows(cached)
            else if (pendingGroupQueue?.isActive != true) {
                val client = api()
                val user = Prefs(app).userId
                pendingGroupQueue = scope.launch {
                    val job = coroutineContext[Job]
                    try { resolveAudio(g.queue, client, user)?.let(loadRows) }
                    catch (cancel: CancellationException) { throw cancel }
                    catch (e: Exception) { error = e.message }
                    finally { if (pendingGroupQueue === job) pendingGroupQueue = null }
                }
            }
        }
        rememberLocal()
        if (!first && syncJob?.isActive == true) return
        syncJob?.cancel()
        syncJob = scope.launch {
            measureClock()
            while (isActive && group != null) {
                if (System.currentTimeMillis() - clockAt > 60_000) measureClock()
                correct()
                delay(500)
            }
        }
    }

    fun leaveGroupLocally() {
        pendingGroupQueue?.cancel(); pendingGroupQueue = null
        awaitingGroupQueue = false
        syncJob?.cancel(); syncJob = null
        group = null
        MusicService.instance?.let { it.pauseAtEndOfMediaItems = SleepTimer.endOfSong; it.playbackParameters = PlaybackParameters(1f) }
    }

    private fun rememberLocal() {
        val p = player()
        lastId = p?.currentMediaItem?.mediaId
        lastPlaying = p?.playWhenReady == true
        lastPos = (p?.currentPosition ?: 0L) / 1000.0
        lastAt = System.currentTimeMillis()
    }

    private fun setRate(r: Float) {
        val p = player() ?: return
        val rate = r.coerceIn(0.95f, 1.05f)
        if (abs(p.playbackParameters.speed - rate) > 0.001f) p.playbackParameters = PlaybackParameters(rate)
    }

    /**
     * Cada medio segundo: dónde debería ir la canción según el ancla del grupo y corrige.
     * Más de medio segundo de diferencia: salto; menos: un poquito más rápido o más lento hasta alcanzar.
     */
    private fun correct() {
        if (awaitingGroupQueue || pendingGroupQueue?.isActive == true) return
        val g = group ?: return
        val p = player() ?: return
        if (System.currentTimeMillis() - ownActionAt > 2500) {
            detectLocal(g, p)?.let { body -> ownActionAt = System.currentTimeMillis(); groupCommand(g.id, body); rememberLocal(); return }
        }
        rememberLocal()
        val cur = g.current ?: return
        if (p.currentMediaItem?.mediaId != cur) return
        if (!g.playing) {
            if (p.playWhenReady) { ownActionAt = System.currentTimeMillis(); p.pause() }
            return
        }
        // Retraso manual de este aparato (parlantes Bluetooth): suena un poco adelante.
        val target = g.anchorPos + (serverNow() - g.anchorAt) / 1000.0 + delayMs / 1000.0
        if (target < 0) {
            if (p.playWhenReady) { ownActionAt = System.currentTimeMillis(); p.pause() }
            return
        }
        if (!p.playWhenReady || p.playbackState != Player.STATE_READY) {
            if (!p.playWhenReady) {
                ownActionAt = System.currentTimeMillis()
                p.seekTo(((target + 0.2) * 1000).toLong())
                p.play()
            }
            return
        }
        val diff = p.currentPosition / 1000.0 - target
        when {
            abs(diff) > 0.5 -> { ownActionAt = System.currentTimeMillis(); p.seekTo(((target + 0.08) * 1000).toLong()); setRate(1f) }
            abs(diff) > 0.02 -> setRate((1 - diff / 2).toFloat())
            else -> setRate(1f)
        }
    }

    /** ¿La persona pausó, siguió, cambió de canción o adelantó aquí? Devuelve la orden para el grupo. */
    private fun detectLocal(g: Api.Grupo, p: Player): JSONObject? {
        val cur = p.currentMediaItem?.mediaId ?: return null
        if (RemoteControl.library?.byId(cur)?.isAudio == false) return null
        if (cur != g.current) {
            if (g.queue.getOrNull(g.index + 1) == cur) return JSONObject().put("action", "next")
            if (g.index > 0 && g.queue.getOrNull(g.index - 1) == cur) return JSONObject().put("action", "previous")
            return localQueueBody()
        }
        if (g.playing && !p.playWhenReady && !lastPlaying && lastId == cur) return JSONObject().put("action", "pause")
        if (!g.playing && p.playWhenReady) return JSONObject().put("action", "resume")
        val pos = p.currentPosition / 1000.0
        val expected = lastPos + if (p.playWhenReady) (System.currentTimeMillis() - lastAt) / 1000.0 else 0.0
        if (lastId == cur && abs(pos - expected) > 4) return JSONObject().put("action", "seek").put("t", pos)
        return null
    }

    /** Escucha el reproductor: al terminar una canción en un grupo, avisa (el grupo decide la siguiente para todos). */
    class Listener(private val ctx: Context) : Player.Listener {
        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            if (reason != Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) return
            val g = group ?: return
            ownActionAt = System.currentTimeMillis()
            // SleepTimer también usa «pausar al final»; en el grupo se vuelve a poner.
            main.post { if (group != null) MusicService.instance?.pauseAtEndOfMediaItems = true }
            groupCommand(g.id, JSONObject().put("action", "ended").put("index", g.index))
        }
    }
}
