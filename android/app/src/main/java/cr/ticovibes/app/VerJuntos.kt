package cr.ticovibes.app

import cr.ticovibes.app.data.item
import cr.ticovibes.app.data.resolve
import cr.ticovibes.app.data.unresolved
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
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
import java.lang.ref.WeakReference
import kotlin.math.abs

/**
 * Ver juntos (como Teleparty o SharePlay), igual que en el iPhone y la web: varias personas ven la misma
 * película o el mismo episodio, cada una en su pantalla. Usa las sesiones de Escuchar juntos del servidor
 * (kind "video"): cualquiera pausa, adelanta o pasa al siguiente episodio y a los demás les pasa igual.
 */
object VerJuntos {
    var state by mutableStateOf<Api.JamState?>(null)
        private set
    var error by mutableStateOf<String?>(null)
    val code: String? get() = state?.code

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var listenJob: Job? = null
    private var watchJob: Job? = null
    private var version = -1
    private var appliedAt = 0L
    private var resolving: String? = null
    private var lastPos = 0.0
    private var lastCheck = 0L
    private var lastPlaying = false
    /** Cuándo llegó `state` (reloj del aparato): la posición de la sesión se calcula desde ahí. */
    private var receivedAt = 0L
    private var correctedAt = 0L
    /** Desde cuándo se está alcanzando corriendo más rápido o más lento (0 = no se está). */
    private var nudgeSince = 0L
    /**
     * Cuánto tarda este aparato en arrancar después de brincar (el server tiene que convertir ese pedazo): se brinca
     * esa cantidad más adelante para caer justo con los demás. Se aprende solo después de cada brinco. Antes brincaba
     * al segundo exacto, tardaba ~3 s en cargar, quedaba otra vez 3 s atrás y así se quedaba.
     */
    private var lead = 0.0
    private var learnLead = false
    /** Cuántos segundos va este aparato adelante (+) o atrás (−) de la sesión; null si no aplica. Sale en la ventana de Ver juntos. */
    var drift by mutableStateOf<Double?>(null)
        private set
    private var app: Context? = null
    /** El último video que Ver juntos abrió en este aparato. */
    private var openedFor: String? = null
    private var player = WeakReference<PlayerActivity>(null)

    private fun api(): Api = Prefs(app!!).api()

    private fun hms(sec: Double): String {
        val t = sec.coerceAtLeast(0.0).toLong()
        return if (t >= 3600) "%d:%02d:%02d".format(t / 3600, t / 60 % 60, t % 60) else "%d:%02d".format(t / 60, t % 60)
    }

    /**
     * Anota algo que hizo este aparato por su cuenta (brincos para alcanzar, errores del video): queda en el
     * registro de fallas de la app y en el de Ver juntos del servidor, para ver después qué pasó si alguien brinca.
     */
    fun note(text: String) {
        Diag.log("juntos", text)
        val c = code ?: return
        val ctx = app ?: return
        scope.launch { withContext(Dispatchers.IO) { Prefs(ctx).api().jamNote(c, text) } }
    }
    val isHost: Boolean get() = state?.hostId != null && state?.hostId == runCatching { Prefs(app!!).userId }.getOrNull()

    suspend fun openSessions(context: Context): List<Api.JamState> {
        app = context.applicationContext
        return runCatching { withContext(Dispatchers.IO) { api().jams().second } }.getOrDefault(emptyList()).filter { it.isVideo }
    }

    /** Empieza Ver juntos con lo que se está viendo en el reproductor. */
    fun start(activity: PlayerActivity) {
        app = activity.applicationContext
        player = WeakReference(activity)
        val id = activity.jamItemId() ?: run { error = "Primero ponga a correr la película o el episodio."; return }
        // El reproductor solo se puede leer en el hilo principal: se toman la posición y la pausa antes de ir a la red.
        val pos = activity.jamPosition()
        val playing = activity.jamPlaying()
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().jamStart(listOf(id), 0, pos, playing, "video") } }
                .onSuccess { follow(it) }.onFailure { error = startError(it) }
        }
    }

    /** Por qué no se pudo empezar, en palabras claras (antes podía salir «null»). */
    private fun startError(e: Throwable): String = when (e) {
        is NotFoundException -> "El servidor no reconoce Ver juntos (código 404). Hay que actualizar TicoVibes en el servidor."
        is cr.ticovibes.app.data.AuthException -> "Se venció la sesión en este aparato. Salga y vuelva a entrar con su usuario."
        is java.net.SocketTimeoutException, is java.net.ConnectException, is java.net.UnknownHostException ->
            "No se pudo conectar con el servidor (${e.javaClass.simpleName}). Revise la conexión."
        else -> "No se pudo empezar: ${e.message ?: e.javaClass.simpleName}"
    }

    fun join(context: Context, code: String, done: () -> Unit = {}) {
        app = context.applicationContext
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().jamJoin(code) } }
                .onSuccess {
                    if (!it.isVideo) { Jam.join(context, code); return@onSuccess }
                    // Si la película no está en la biblioteca de esta persona (p. ej. perfil infantil), se dice en vez de no hacer nada.
                    val cur = it.current
                    val known = if (cur == null) true else try { api().item(RemoteControl.library, cur) != null }
                        catch (e: kotlinx.coroutines.CancellationException) { throw e }
                        catch (e: Exception) { error = "No se pudo unir: ${e.message}"; return@onSuccess }
                    if (!known) {
                        error = "Esa película o serie no está en su biblioteca de TicoVibes, así que no se puede abrir aquí."
                        runCatching { withContext(Dispatchers.IO) { api().jamLeave(it.code) } }
                        return@onSuccess
                    }
                    joined(context, it); done()
                }
                .onFailure { error = if (it is NotFoundException) "Esa sesión ya terminó." else "No se pudo unir: ${it.message}" }
        }
    }

    /** Ya unida (también desde Escuchar juntos con un código de video). */
    fun joined(context: Context, s: Api.JamState) {
        app = context.applicationContext
        follow(s)
    }

    /** all: «Terminar para todos» (quien la empezó). Si no, sale solo este aparato y los demás siguen. */
    fun leave(all: Boolean = false) {
        val c = code ?: return
        stop()
        scope.launch { withContext(Dispatchers.IO) { api().jamLeave(c, all) } }
    }

    /** Aviso en pantalla (sale encima de cualquier pantalla de la app, también en la tele). */
    private fun toast(text: String) {
        val ctx = app ?: return
        android.widget.Toast.makeText(ctx, text, android.widget.Toast.LENGTH_LONG).show()
    }

    /**
     * El reproductor de video se abrió: si hay sesión, se pone igual que ella (en el segundo de ahora, no el de cuando llegó).
     * Si la persona abrió otra película o serie por su cuenta, sale de Ver juntos (los demás siguen); antes la
     * mandaba a todos.
     */
    fun attach(activity: PlayerActivity) {
        player = WeakReference(activity)
        val s = state ?: return
        if (s.current != null && !activity.jamSameTitle(s.current)) {
            leave()
            toast("Saliste de Ver juntos porque abriste otro video.")
            return
        }
        apply(s, fresh = false)
    }

    /** Por dónde va la sesión ahora mismo: lo que dijo el servidor más lo que ha corrido desde que llegó. */
    private fun sessionNow(s: Api.JamState): Double =
        s.position + if (s.playing) (SystemClock.elapsedRealtime() - receivedAt) / 1000.0 else 0.0

    /**
     * Se cerró el reproductor. Ya no saca de Ver juntos: antes, al salir de la película (para cambiar algo o porque
     * se trabó) se cerraba la sesión para todos sin avisar y cada quien seguía solo. Al volver a abrirla, se pone
     * otra vez en el segundo de los demás. Para salir de verdad está «Salir de Ver juntos».
     */
    fun detach(activity: PlayerActivity, leaving: Boolean) {
        if (player.get() !== activity) return
        player = WeakReference(null)
        if (leaving && code != null) Diag.log("juntos", "cerró el reproductor; sigue en Ver juntos")
    }

    private fun stop() {
        openedFor = null
        player.get()?.jamRate(1f)
        listenJob?.cancel(); listenJob = null
        watchJob?.cancel(); watchJob = null
        state = null
        version = -1
    }

    private fun follow(s: Api.JamState) {
        val first = code != s.code
        apply(s)
        if (!first) return
        listenJob?.cancel()
        listenJob = scope.launch { listen(s.code) }
        watchJob?.cancel()
        watchJob = scope.launch { while (isActive) { delay(1000); watchLocal() } }
    }

    private suspend fun listen(c: String) {
        var misses = 0
        while (scope.isActive && code == c) {
            val r = runCatching { withContext(Dispatchers.IO) { api().jamWait(c, version) } }
            if (code != c) return
            r.onSuccess { s ->
                misses = 0
                if (s.ended) { stop(); error = "Terminó Ver juntos."; toast("Terminó Ver juntos."); return }
                val before = state?.members.orEmpty().map { it.name }.toSet()
                val now = s.members.map { it.name }.toSet()
                (before - now).forEach { toast("$it salió de Ver juntos.") }
                (now - before).takeIf { before.isNotEmpty() }?.forEach { toast("$it se unió a Ver juntos.") }
                apply(s)
            }.onFailure {
                misses++
                delay(2000L * misses.coerceAtMost(5))
            }
        }
    }

    /** Pone este aparato igual que la sesión: la misma película, el mismo segundo, en pausa o corriendo. */
    private fun apply(s: Api.JamState, fresh: Boolean = true) {
        val now = SystemClock.elapsedRealtime()
        if (fresh) receivedAt = now
        state = s
        version = s.version
        val ctx = app ?: return
        val id = s.current ?: return
        val lib = RemoteControl.library ?: return
        val item = lib.byId(id)
        if (item == null) {
            // Con el arranque liviano el título puede no estar cargado: se pide y se vuelve a aplicar lo último.
            if (lib.unresolved(listOf(id)).isNotEmpty() && resolving != id) {
                resolving = id
                scope.launch {
                    val ok = try { api().resolve(lib, listOf(id)); true }
                        catch (e: kotlinx.coroutines.CancellationException) { throw e }
                        catch (_: Exception) { delay(3000); false }
                    resolving = null
                    state?.takeIf { code != null && (ok || it.current == id) }?.let { apply(it, fresh = false) }
                }
            }
            return
        }
        val pos = sessionNow(s)
        appliedAt = now
        lastCheck = now
        lastPlaying = s.playing
        lastPos = pos
        val p = player.get()
        // Con el reproductor cerrado solo se vuelve a abrir si los demás pusieron otro video (o al unirse): una pausa
        // o un adelanto de otro no abre la película encima de lo que esta persona esté haciendo.
        if (p == null && openedFor == id) return
        openedFor = id
        if (p != null && !p.isFinishing && p.jamSameTitle(id)) {
            val mine = p.jamPosition()
            if (abs(mine - pos) > 30) note("sigue a ${s.by ?: "la sesión"}: de ${hms(mine)} a ${hms(pos)}")
        }
        if (p != null && !p.isFinishing && p.follow(id, pos, s.playing)) { lastPos = p.jamPosition(); return }
        // Otra película o el reproductor está cerrado: se abre en el segundo de los demás.
        p?.finishForJam()
        val i = PlayerActivity.intent(ctx, listOf(item), 0, false)
            .putExtra(PlayerActivity.EXTRA_START_SECONDS, pos.toLong().coerceAtLeast(1))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(i)
    }

    /**
     * Cada segundo:
     * - Si alguien hizo algo en este aparato (pausa, adelantó, otro episodio), se manda a los demás.
     * - Si no, y este aparato se quedó atrás o se adelantó (se trabó cargando, el aparato es más lento), se pone
     *   solo en el segundo de la sesión, sin avisar a nadie. Antes no se corregía nunca, y al primer toque de
     *   cualquiera los demás brincaban a ese segundo atrasado: unos veían partes repetidas y otros se las saltaban.
     *
     * Ver otra versión del mismo título (4K en uno y 1080p en otro) cuenta como lo mismo. Antes contaba como
     * «cambió de película»: los dos aparatos se mandaban su versión cada 2,5 s y se hacían brincar uno al otro.
     */
    private fun watchLocal() {
        val c = code ?: return
        val s = state ?: return
        val p = player.get() ?: return
        p.jamItemId() ?: return
        val now = SystemClock.elapsedRealtime()
        val pos = p.jamPosition()
        val playing = p.jamPlaying()
        // Lo que este aparato debería marcar si nadie tocó nada aquí (según cómo iba él, no la sesión).
        val expected = lastPos + if (lastPlaying) (now - lastCheck) / 1000.0 else 0.0
        val wasPlaying = lastPlaying
        lastPos = pos
        lastCheck = now
        lastPlaying = playing
        if (now - appliedAt < 2500 || p.jamBuffering()) return
        // Un brinco grande que nadie pidió aquí (el reproductor volvió a cargar o se cayó a la conversión en vivo):
        // se anota, porque si se manda a los demás los mueve a todos.
        if (abs(pos - expected) > 30 && playing == wasPlaying) Diag.log("juntos", "este aparato pasó de ${hms(expected)} a ${hms(pos)} sin la sesión")
        val touched = !p.jamSameTitle(s.current) || playing != s.playing || abs(pos - expected) > 4
        if (touched) {
            appliedAt = now
            val id = p.jamItemId() ?: return
            scope.launch {
                runCatching { withContext(Dispatchers.IO) { api().jamUpdate(c, listOf(id), 0, pos, playing) } }
                    .onSuccess { if (code == c) { state = it; version = it.version; receivedAt = SystemClock.elapsedRealtime() } }
            }
            return
        }
        val d = pos - sessionNow(s) // + = este aparato va adelantado
        drift = if (s.playing == playing) d else null
        if (!playing || !s.playing) { p.jamRate(1f); nudgeSince = 0; return }
        // Primera medida después de un brinco (ya cargó y corre): cuánto quedó atrás o adelante es lo que tarda en arrancar.
        if (learnLead) { learnLead = false; lead = (lead - d).coerceIn(0.0, 10.0) }
        // Desfase chico: se alcanza sin brincar, corriendo un 5 % más rápido o más lento hasta quedar a menos de 0,15 s.
        // No se nota y deja las dos pantallas iguales aunque estén en el mismo cuarto.
        if (abs(d) <= 3) {
            val want = when { d < -1.5 -> 1.1f; d < -0.4 -> 1.05f; d > 1.5 -> 0.9f; d > 0.4 -> 0.95f; abs(d) < 0.15 -> 1f; else -> null }
            if (want != null) p.jamRate(want)
            val nudging = p.jamRateNow() != 1f
            if (!nudging) { nudgeSince = 0; if (want == null || want == 1f) return }
            if (nudgeSince == 0L) nudgeSince = now
            // Respaldo: si con el sonido directo a una barra (Dolby/DTS) el aparato no puede cambiar la velocidad,
            // o en 12 s no lo logró, se brinca al segundo de la sesión.
            if (abs(d) < 1 || (nudging && now - nudgeSince < 12_000)) return
        }
        // Desfase grande: se brinca al segundo de la sesión (cada 8 s como mucho, para no quedar brincando si el
        // servidor tarda en dar ese pedazo).
        p.jamRate(1f)
        nudgeSince = 0
        if (now - correctedAt < 8000) return
        // Más de 30 s: antes de brincar se pregunta al servidor por dónde va de verdad. Lo que este aparato tiene
        // guardado puede ser viejo (se perdió un aviso) y no debe brincar minutos por eso.
        if (abs(d) > 30) { correctedAt = now; recheck(c, pos); return }
        syncNow()
    }

    private fun recheck(c: String, mine: Double) {
        scope.launch {
            val s = runCatching { withContext(Dispatchers.IO) { api().jamNow(c) } }.getOrNull() ?: return@launch
            if (code != c || s.ended) return@launch
            val there = s.position
            if (abs(mine - there) <= 30) { apply(s); return@launch }
            note("iba en ${hms(mine)} y la sesión en ${hms(there)}: brinca para alcanzarla")
            apply(s)
        }
    }

    /** «Sincronizar ahora»: este aparato brinca al segundo de la sesión (no mueve a los demás). */
    fun syncNow() {
        val s = state ?: return
        val p = player.get() ?: return
        val id = s.current ?: return
        val now = SystemClock.elapsedRealtime()
        correctedAt = now
        appliedAt = now
        p.jamRate(1f)
        val target = sessionNow(s) + if (s.playing) lead else 0.0
        if (p.follow(id, target, s.playing)) { lastPos = p.jamPosition(); lastCheck = now; learnLead = s.playing }
    }
}
