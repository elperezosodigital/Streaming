package cr.ticovibes.app

import cr.ticovibes.app.data.resolve
import cr.ticovibes.app.data.unresolved
import android.content.Context
import android.net.wifi.WifiManager
import android.os.PowerManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.NotFoundException
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * Escuchar juntos (como Jam de Spotify o SharePlay), igual que en el iPhone y la web: cada aparato toca la
 * música por su cuenta y sigue lo que dice el servidor (la misma canción, el mismo segundo, en pausa o sonando).
 * Cualquiera pone pausa, salta, elige otra canción o agrega a la fila; los demás lo ven al instante.
 */
object Jam {
    var state by mutableStateOf<Api.JamState?>(null)
        private set
    var error by mutableStateOf<String?>(null)
    val code: String? get() = state?.code

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var listenJob: Job? = null
    private var watchJob: Job? = null
    private var version = -1
    /** Cuántos segundos va este aparato adelante (+) o atrás (−) de la sesión; null si no aplica. */
    var drift by mutableStateOf<Double?>(null)
        private set
    /** Cuándo llegó [state]. */
    private var receivedAt = 0L
    /** Este aparato ya se puso igual que [state] (falso si la biblioteca no había cargado o no tiene la canción). */
    private var applied = false
    /** Mandando un cambio de este aparato: mientras contesta no se corrige ni se manda otro. */
    private var pushing = false
    private var retryAt = 0L
    /** Lo último que quedó igual con la sesión: la fila, y si la persona movió la canción a mano desde entonces. */
    private var seenQueue: List<String> = emptyList()
    private var seeked = false
    /** Este código está moviendo el reproductor: no es algo que hizo la persona. */
    private var own = false
    private var changeSince = 0L
    /** Cuánto dura de verdad la canción de la sesión (la biblioteca la tiene redondeada). */
    private var realDuration: Pair<String, Double>? = null
    /** Reloj del server menos el de este aparato (ms), cuánto tardó esa medida y cuándo se hizo. */
    private class Clock(val offset: Double, val rtt: Double, val at: Long)
    private var clock: Clock? = null
    /** Cuánto tarda este aparato en volver a sonar después de un salto (se aprende solo): se salta esa cantidad más adelante. */
    private var lead = 0.1
    private var learnLead = false
    private var jumpedAt = 0L
    private var jumps = 0
    private var nudging = false
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    private var awake = false
    private lateinit var app: Context

    private fun api(): Api = Prefs(app).api()
    private fun myId() = Prefs(app).userId
    val isHost: Boolean get() = state?.hostId != null && state?.hostId == runCatching { myId() }.getOrNull()
    /** En la sesión de otra persona el autoplay lo pone quien la empezó (si no, cada aparato pondría otra cosa). */
    val isGuest: Boolean get() = state != null && !isHost

    private fun player(): Player? = MusicService.instance
    private fun isRadio(p: Player) = p.currentMediaItem?.mediaMetadata?.extras?.getBoolean("radio") == true || Listen.isListen(p.currentMediaItem)

    /** Al abrir la app: si esta persona ya estaba en una sesión, sigue en ella. */
    fun resume(context: Context) {
        app = context.applicationContext
        if (state != null) return
        scope.launch {
            val mine = runCatching { withContext(Dispatchers.IO) { api().jams().first } }.getOrNull() ?: return@launch
            if (mine.ended) return@launch
            if (mine.isVideo) VerJuntos.joined(app, mine) else follow(mine)
        }
    }

    suspend fun openSessions(context: Context): List<Api.JamState> {
        app = context.applicationContext
        val open = runCatching { withContext(Dispatchers.IO) { api().jams().second } }.getOrNull() ?: return emptyList()
        return open.filter { !it.isVideo }.also { friends = it }
    }

    /** Sesiones de música abiertas por amigos: con alguna sale el botón junto a la foto del perfil. */
    var friends by mutableStateOf<List<Api.JamState>>(emptyList())
        private set

    fun start(context: Context) {
        app = context.applicationContext
        val p = player() ?: run { error = "Ponga primero una canción."; return }
        val (ids, idx) = window(p)
        if (ids.isEmpty()) { error = "Ponga primero una canción."; return }
        // El reproductor solo se lee en el hilo principal (en el de red falla con «wrong thread»).
        scope.launch {
            measureClock()
            val pos = p.currentPosition / 1000.0
            val playing = p.playWhenReady
            val at = serverNow()
            runCatching { withContext(Dispatchers.IO) { api().jamStart(ids, idx, pos, playing, at = at) } }
                .onSuccess { follow(it) }.onFailure { error = "No se pudo empezar: ${it.message}" }
        }
    }

    fun join(context: Context, code: String) {
        app = context.applicationContext
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().jamJoin(code) } }
                // El código era de Ver juntos (una película): lo sigue el reproductor de video.
                .onSuccess { if (it.isVideo) VerJuntos.joined(app, it) else follow(it) }
                .onFailure { error = if (it is NotFoundException) "Esa sesión ya terminó." else "No se pudo unir: ${it.message}" }
        }
    }

    fun leave(all: Boolean = false) {
        val c = code ?: return
        leaveLocal()
        scope.launch { withContext(Dispatchers.IO) { api().jamLeave(c, all) } }
    }

    /** Deja de seguir la sesión en este aparato (p. ej. al cambiar de usuario). */
    fun leaveLocal() {
        listenJob?.cancel(); listenJob = null
        watchJob?.cancel(); watchJob = null
        state = null
        version = -1
        applied = false
        pushing = false
        drift = null
        nudging = false
        player()?.let { setRate(it, 1f) }
        keepAwake()
    }

    fun add(ids: List<String>) {
        val c = code ?: return
        scope.launch { runCatching { withContext(Dispatchers.IO) { api().jamAdd(c, ids) } }.onSuccess { if (code == c) receive(it) } }
    }

    private fun follow(s: Api.JamState) {
        val first = code != s.code
        if (first) { applied = false; pushing = false; jumps = 0; seeked = false }
        receive(s)
        if (!first) return
        listenJob?.cancel()
        listenJob = scope.launch { listen(s.code) }
        watchJob?.cancel()
        watchJob = scope.launch {
            measureClock()
            while (isActive) {
                if (System.currentTimeMillis() - (clock?.at ?: 0L) > 60_000) launch { measureClock() }
                tick()
                delay(500)
            }
        }
    }

    private suspend fun listen(c: String) {
        var misses = 0
        while (scope.isActive && code == c) {
            val r = runCatching { withContext(Dispatchers.IO) { api().jamWait(c, version) } }
            if (code != c) return
            r.onSuccess { s ->
                misses = 0
                if (s.ended) { leaveLocal(); error = "Terminó la sesión de Escuchar juntos."; return }
                receive(s)
            }.onFailure {
                misses++
                delay(2000L * misses.coerceAtMost(5))
            }
        }
    }

    // ----- Reloj común -----

    /** Hora del server ahora (ms), o null si no se ha podido medir. */
    private fun serverNow(): Double? = clock?.let { System.currentTimeMillis() + it.offset }

    /** Seis idas y vueltas y se queda con la más rápida (la más exacta). Una medida mala (red ocupada) no reemplaza a una buena reciente. */
    private suspend fun measureClock() {
        var best: Pair<Double, Double>? = null
        repeat(6) {
            val m = withContext(Dispatchers.IO) { api().serverClock() }
            if (m != null && m.second < (best?.second ?: Double.MAX_VALUE)) best = m
            delay(80)
        }
        val b = best ?: return
        val now = System.currentTimeMillis()
        val old = clock
        if (old != null && b.second > old.rtt * 1.5 && now - old.at < 300_000) return
        clock = Clock(b.first, b.second, now)
    }

    /** Por dónde va la sesión en este instante. */
    private fun sessionNow(s: Api.JamState): Double {
        if (!s.playing) return s.position
        val now = serverNow()
        if (now != null && s.serverTime > 0) return s.position + (now - s.serverTime) / 1000
        return s.position + (System.currentTimeMillis() - receivedAt) / 1000.0
    }

    // ----- Lo que llega de la sesión -----

    private fun receive(s: Api.JamState) {
        val news = s.version != version || state == null
        state = s
        version = s.version
        receivedAt = System.currentTimeMillis()
        // Mientras se manda un cambio de aquí, lo que llegue se mira al terminar (push).
        if (pushing) return
        if (news || !applied) applied = put(s)
    }

    private inline fun <T> byUs(f: () -> T): T { own = true; try { return f() } finally { own = false } }

    private var fetching: kotlinx.coroutines.Job? = null

    private fun fetch(lib: cr.ticovibes.app.data.Library, ids: List<String>) {
        if (fetching?.isActive == true) return
        fetching = scope.launch {
            val ok = try { api().resolve(lib, ids); true }
                catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (_: Exception) { delay(3000); false }
            if (ok && !pushing && !applied) state?.let { applied = put(it) } // si no, lo intenta la vigilancia
        }
    }

    /** Pone este aparato igual que la sesión: la misma fila, canción y segundo, sonando o en pausa. */
    private fun put(s: Api.JamState): Boolean = byUs {
        val lib = RemoteControl.library ?: return false
        // La fila se pone completa: con el arranque liviano primero se piden las canciones que falten.
        val missing = lib.unresolved(listOfNotNull(s.current) + s.queue)
        if (missing.isNotEmpty()) { fetch(lib, missing); return false }
        val cur = s.current?.let { lib.byId(it) } ?: return false
        val items = s.queue.mapNotNull { lib.byId(it) }.filter { it.isAudio }.ifEmpty { listOf(cur) }
        val idx = if (items.size == s.queue.size && items.getOrNull(s.index)?.id == cur.id) s.index
            else items.indexOfFirst { it.id == cur.id }.coerceAtLeast(0)
        val pos = sessionNow(s).coerceAtLeast(0.0)
        changeSince = 0
        MusicService.connect(app)
        val p = MusicService.player(app)
        if (p.currentMediaItem?.mediaId != cur.id) {
            // Otro aparato ya pasó a la siguiente, que aquí está cargada: entra al instante.
            if (s.playing && pos < 3 && p.playWhenReady && p.hasNextMediaItem() && p.getMediaItemAt(p.nextMediaItemIndex).mediaId == cur.id) {
                p.seekToNextMediaItem()
            } else {
                MusicService.endlessPool = null
                p.shuffleModeEnabled = false
                p.setMediaItems(items.map { PlayerActivity.musicItem(app, it) }, idx, ((pos + if (s.playing) lead else 0.0) * 1000).toLong())
                p.prepare()
                jumpedAt = System.currentTimeMillis()
                learnLead = s.playing
            }
            seeked = false
        }
        // Se iguala la fila de lo que sigue.
        val want = items.drop(idx + 1).map { it.id }
        val have = (p.currentMediaItemIndex + 1 until p.mediaItemCount).map { p.getMediaItemAt(it).mediaId }
        if (want != have) {
            MusicService.endlessPool = null
            if (p.mediaItemCount > p.currentMediaItemIndex + 1) p.removeMediaItems(p.currentMediaItemIndex + 1, p.mediaItemCount)
            p.addMediaItems(items.drop(idx + 1).map { PlayerActivity.musicItem(app, it) })
        }
        if (s.playing) {
            if (p.playbackState == Player.STATE_IDLE) p.prepare()
            if (!p.playWhenReady) p.play()
        } else {
            if (p.playWhenReady) p.pause()
            if (abs(p.currentPosition / 1000.0 - pos) > 0.1) p.seekTo((pos * 1000).toLong())
        }
        seenQueue = queueIds(p)
        keepAwake()
        true
    }

    // ----- Con el teléfono bloqueado -----

    /** MusicService sigue en primer plano aunque la música esté en pausa: así el aparato se entera cuando otro le da play. */
    val holdsForeground: Boolean get() = state != null

    /**
     * En pausa y con la pantalla apagada, el teléfono se duerme y ya no se entera cuando otra persona vuelve a poner
     * la música. Mientras la sesión está en pausa se mantiene despierto, 30 minutos como mucho por la batería.
     */
    private fun keepAwake() {
        val need = state != null && player()?.isPlaying != true
        if (need == awake) return
        awake = need
        runCatching {
            if (need) {
                if (wake == null) {
                    wake = (app.getSystemService(Context.POWER_SERVICE) as PowerManager)
                        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ticovibes:juntos").apply { setReferenceCounted(false) }
                    @Suppress("DEPRECATION")
                    wifi = (app.getSystemService(Context.WIFI_SERVICE) as WifiManager)
                        .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "ticovibes:juntos").apply { setReferenceCounted(false) }
                }
                wake?.acquire(30 * 60_000L)
                wifi?.acquire()
                scope.launch { delay(30 * 60_000L); if (wake?.isHeld != true) runCatching { wifi?.release() } }
            } else {
                wake?.let { if (it.isHeld) it.release() }
                wifi?.let { if (it.isHeld) it.release() }
            }
        }
    }

    // ----- Vigilar y corregir, dos veces por segundo -----

    private fun queueIds(p: Player): List<String> {
        val lib = RemoteControl.library
        return (0 until p.mediaItemCount).map { p.getMediaItemAt(it).mediaId }.filter { lib?.byId(it)?.isAudio ?: true }
    }

    /** La fila alrededor de la que suena (el server guarda hasta 500). */
    private fun window(p: Player): Pair<List<String>, Int> {
        val lib = RemoteControl.library
        val songs = (0 until p.mediaItemCount).map { it to p.getMediaItemAt(it).mediaId }.filter { lib?.byId(it.second)?.isAudio ?: true }
        val i = songs.indexOfFirst { it.first == p.currentMediaItemIndex }.coerceAtLeast(0)
        val from = (i - 50).coerceAtLeast(0)
        return songs.drop(from).take(500).map { it.second } to i - from
    }

    private fun tick() {
        val s = state ?: return
        keepAwake()
        if (pushing) return
        if (!applied) { applied = put(s); return }
        val p = player() ?: return
        val cur = p.currentMediaItem?.mediaId
        if (cur == null || isRadio(p)) { drift = null; return } // radio, podcast: aparte
        val otherSong = cur != s.current
        if (!otherSong && p.duration != C.TIME_UNSET && p.duration > 0) realDuration = cur to p.duration / 1000.0
        val playing = p.playWhenReady
        val toggled = playing != s.playing
        val otherQueue = queueIds(p) != seenQueue
        if (!otherSong && !seeked && !toggled && !otherQueue) { changeSince = 0; correct(s, p); return }

        val now = System.currentTimeMillis()
        if (now < retryAt) return
        // Mucho rato sin saber de la sesión (el teléfono estuvo dormido): primero se pregunta cómo va, para no mandar algo viejo.
        if (now - receivedAt > 40_000) { catchUp(); return }
        // La canción terminó sola y siguió la próxima: arranca justo donde terminó la anterior, igual para todos.
        val old = realDuration?.takeIf { it.first == s.current }?.second ?: 0.0
        if (otherSong && !seeked && !toggled && playing && old > 0 && s.queue.isNotEmpty()) {
            val next = (s.index + 1) % s.queue.size
            val over = sessionNow(s) - old
            if (s.queue[next] == cur && over > -3 && over < 4) {
                push(p, null, next, over.coerceAtLeast(0.0), true)
                return
            }
        }
        // Otra canción o un salto a mano: se manda cuando ya suena, para que nadie pierda el principio mientras carga.
        if (changeSince == 0L) changeSince = now
        if ((otherSong || seeked) && playing && p.playbackState == Player.STATE_BUFFERING && now - changeSince < 4000) return
        val (ids, idx) = window(p)
        val sendQueue = otherSong || otherQueue
        push(p, if (sendQueue) ids else null, if (sendQueue) idx else null,
            if (otherSong || seeked || toggled) p.currentPosition / 1000.0 else sessionNow(s).coerceAtLeast(0.0), playing)
    }

    private fun catchUp() {
        val c = code ?: return
        pushing = true
        scope.launch {
            val r = runCatching { withContext(Dispatchers.IO) { api().jamNow(c) } }.getOrNull()
            if (code != c) return@launch
            pushing = false
            when {
                r == null -> retryAt = System.currentTimeMillis() + 2000
                r.ended -> { leaveLocal(); error = "Terminó la sesión de Escuchar juntos." }
                else -> receive(r)
            }
        }
    }

    /** Manda a los demás lo que la persona hizo aquí. */
    private fun push(p: Player, queue: List<String>?, index: Int?, position: Double, playing: Boolean) {
        val c = code ?: return
        val base = version
        val wasSeeked = seeked
        val oldQueue = seenQueue
        val at = serverNow()
        pushing = true
        changeSince = 0
        seeked = false
        seenQueue = queueIds(p)
        scope.launch {
            val r = runCatching { withContext(Dispatchers.IO) { api().jamMusic(c, queue, index, position, playing, at) } }.getOrNull()
            if (code != c) return@launch
            pushing = false
            if (r == null) {
                seeked = seeked || wasSeeked
                seenQueue = oldQueue
                retryAt = System.currentTimeMillis() + 1000
                return@launch
            }
            if (r.version >= version) { state = r; version = r.version; receivedAt = System.currentTimeMillis() }
            // Alguien más cambió algo al mismo tiempo: se toma como quedó.
            if (version > base + 1) state?.let { applied = put(it) }
        }
    }

    private fun setRate(p: Player, rate: Float) {
        if (isRadio(p)) return // un podcast va a su propia velocidad
        if (abs(p.playbackParameters.speed - rate) > 0.001f) p.playbackParameters = PlaybackParameters(rate)
    }

    /**
     * Compara el segundo de este aparato con el de la sesión y lo acomoda, sin mover a los demás: poca diferencia,
     * un poquito más rápido o más lento (no se nota); más de medio segundo, un salto. La misma cuenta que el iPhone y la web.
     */
    private fun correct(s: Api.JamState, p: Player) {
        if (Aparatos.inGroup) { drift = null; nudging = false; return }
        if (!s.playing) { drift = null; nudging = false; setRate(p, 1f); return }
        if (!p.isPlaying) return
        val target = sessionNow(s) + Aparatos.delayMs / 1000.0 // con el ajuste a mano de Mis aparatos
        // Ya se acaba: la siguiente entra sola.
        val dur = p.duration
        if (dur != C.TIME_UNSET && dur > 0 && target > dur / 1000.0 - 1) { setRate(p, 1f); nudging = false; return }
        val d = p.currentPosition / 1000.0 - target
        drift = (d * 10).roundToInt() / 10.0
        val now = System.currentTimeMillis()
        if (learnLead) { learnLead = false; if (abs(d) < 5) lead = (lead - d).coerceIn(0.0, 3.0) }
        if (abs(d) > 0.5 && now - jumpedAt > minOf(30_000.0, 2000 * 2.0.pow(jumps))) {
            // Con mala red cada salto cuesta otra carga: si no queda bien, se espera cada vez más antes del siguiente.
            jumpedAt = now
            jumps++
            learnLead = true
            nudging = false
            setRate(p, 1f)
            byUs { p.seekTo(((target + lead).coerceAtLeast(0.0) * 1000).toLong()) }
            return
        }
        if (abs(d) < 0.15) jumps = 0
        if (abs(d) > 0.06) nudging = true else if (abs(d) < 0.02) nudging = false
        val step = if (abs(d) > 0.2) 0.05f else 0.02f
        setRate(p, if (!nudging) 1f else if (d < 0) 1f + step else 1f - step)
    }

    /** Lo engancha MusicService: se entera cuando la persona mueve la canción a mano. */
    val listener = object : Player.Listener {
        override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
            if (state == null || own || reason != Player.DISCONTINUITY_REASON_SEEK) return
            if (oldPosition.mediaItemIndex == newPosition.mediaItemIndex && abs(newPosition.positionMs - oldPosition.positionMs) > 500) seeked = true
        }
    }
}
