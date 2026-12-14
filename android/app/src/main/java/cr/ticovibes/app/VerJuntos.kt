package cr.ticovibes.app

import android.content.Context
import android.content.Intent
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
    private var lastPos = 0.0
    private var lastCheck = 0L
    private var app: Context? = null
    private var player = WeakReference<PlayerActivity>(null)

    private fun api(): Api = Prefs(app!!).api()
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
                    if (cur != null && RemoteControl.library?.byId(cur) == null) {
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

    fun leave() {
        val c = code ?: return
        stop()
        scope.launch { withContext(Dispatchers.IO) { api().jamLeave(c) } }
    }

    /** El reproductor de video se abrió: si hay sesión, se pone igual que ella. */
    fun attach(activity: PlayerActivity) {
        player = WeakReference(activity)
        state?.let { apply(it) }
    }

    /** Se cerró el reproductor (no por cambiar de episodio): quien cierra sale de Ver juntos. */
    fun detach(activity: PlayerActivity, leaving: Boolean) {
        if (player.get() !== activity) return
        player = WeakReference(null)
        if (leaving && code != null) leave()
    }

    private fun stop() {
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
                if (s.ended) { stop(); error = "Terminó Ver juntos."; return }
                apply(s)
            }.onFailure {
                misses++
                delay(2000L * misses.coerceAtMost(5))
            }
        }
    }

    /** Pone este aparato igual que la sesión: la misma película, el mismo segundo, en pausa o corriendo. */
    private fun apply(s: Api.JamState) {
        state = s
        version = s.version
        val ctx = app ?: return
        val id = s.current ?: return
        val item = RemoteControl.library?.byId(id) ?: return
        appliedAt = System.currentTimeMillis()
        lastPos = s.position
        lastCheck = appliedAt
        val p = player.get()
        if (p != null && !p.isFinishing && p.follow(id, s.position, s.playing)) return
        // Otra película o el reproductor está cerrado: se abre en el segundo de los demás.
        p?.finishForJam()
        val i = PlayerActivity.intent(ctx, listOf(item), 0, false)
            .putExtra(PlayerActivity.EXTRA_START_SECONDS, s.position.toLong().coerceAtLeast(1))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(i)
    }

    /** Cada segundo: si alguien hizo algo en este aparato (pausa, adelantó, otro episodio), se manda a los demás. */
    private fun watchLocal() {
        val c = code ?: return
        val s = state ?: return
        val p = player.get() ?: return
        val id = p.jamItemId() ?: return
        val now = System.currentTimeMillis()
        val pos = p.jamPosition()
        val expected = lastPos + if (s.playing) (now - lastCheck) / 1000.0 else 0.0
        lastPos = pos
        lastCheck = now
        if (now - appliedAt < 2500 || p.jamBuffering()) return
        val playing = p.jamPlaying()
        val changed = id != s.current || playing != s.playing || abs(pos - expected) > 4
        if (!changed) return
        appliedAt = now
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().jamUpdate(c, listOf(id), 0, pos, playing) } }
                .onSuccess { state = it; version = it.version }
        }
    }
}
