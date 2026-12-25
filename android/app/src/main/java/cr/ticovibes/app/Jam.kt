package cr.ticovibes.app

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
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
    /** Cuándo se puso este aparato igual que la sesión: lo que pase justo después no se reenvía. */
    private var appliedAt = 0L
    private var lastPos = 0.0
    private var lastCheck = 0L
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
        return runCatching { withContext(Dispatchers.IO) { api().jams().second } }.getOrDefault(emptyList()).filter { !it.isVideo }
    }

    fun start(context: Context) {
        app = context.applicationContext
        val p = player() ?: run { error = "Ponga primero una canción."; return }
        val (ids, idx) = localQueue(p)
        if (ids.isEmpty()) { error = "Ponga primero una canción."; return }
        // El reproductor solo se lee en el hilo principal (en el de red falla con «wrong thread»).
        val pos = p.currentPosition / 1000.0
        val playing = p.isPlaying
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().jamStart(ids, idx, pos, playing) } }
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
    }

    fun add(ids: List<String>) {
        val c = code ?: return
        scope.launch { runCatching { withContext(Dispatchers.IO) { api().jamAdd(c, ids) } }.onSuccess { apply(it) } }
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
                if (s.ended) { leaveLocal(); error = "Terminó la sesión de Escuchar juntos."; return }
                apply(s)
            }.onFailure {
                misses++
                delay(2000L * misses.coerceAtMost(5))
            }
        }
    }

    /** Pone este aparato igual que la sesión. */
    private fun apply(s: Api.JamState) {
        state = s
        version = s.version
        val lib = RemoteControl.library ?: return
        val cur = s.current?.let { lib.byId(it) } ?: return
        val items = s.queue.mapNotNull { lib.byId(it) }.filter { it.isAudio }.ifEmpty { listOf(cur) }
        val idx = items.indexOfFirst { it.id == cur.id }.coerceAtLeast(0)
        val posMs = (s.position * 1000).toLong().coerceAtLeast(0)
        appliedAt = System.currentTimeMillis()
        MusicService.connect(app)
        val p = MusicService.player(app)
        if (p.currentMediaItem?.mediaId != cur.id) {
            MusicService.endlessPool = null
            p.setMediaItems(items.map { PlayerActivity.musicItem(app, it) }, idx, posMs + if (s.playing) 700 else 0)
            p.prepare()
            p.playWhenReady = s.playing
        } else {
            // Misma canción: se iguala la fila de lo que sigue, el segundo y la pausa.
            val want = items.drop(idx + 1).map { it.id }
            val have = (p.currentMediaItemIndex + 1 until p.mediaItemCount).map { p.getMediaItemAt(it).mediaId }
            if (want != have) {
                if (p.mediaItemCount > p.currentMediaItemIndex + 1) p.removeMediaItems(p.currentMediaItemIndex + 1, p.mediaItemCount)
                p.addMediaItems(items.drop(idx + 1).map { PlayerActivity.musicItem(app, it) })
            }
            if (abs(p.currentPosition - posMs) > 2000) p.seekTo(posMs)
            if (s.playing != p.playWhenReady) p.playWhenReady = s.playing
        }
        lastPos = s.position
        lastCheck = System.currentTimeMillis()
    }

    private fun localQueue(p: Player): Pair<List<String>, Int> {
        val ids = (0 until p.mediaItemCount).map { p.getMediaItemAt(it).mediaId }
        val lib = RemoteControl.library
        val songs = ids.filter { id -> lib?.byId(id)?.isAudio ?: true }
        val cur = p.currentMediaItem?.mediaId
        return songs to songs.indexOf(cur).coerceAtLeast(0)
    }

    /** Cada segundo: si la persona hizo algo en este aparato (otra canción, pausa, adelantó), se manda a los demás. */
    private fun watchLocal() {
        val c = code ?: return
        val s = state ?: return
        val p = player() ?: return
        val now = System.currentTimeMillis()
        val pos = p.currentPosition / 1000.0
        val expected = lastPos + if (p.isPlaying) (now - lastCheck) / 1000.0 else 0.0
        lastPos = pos
        lastCheck = now
        if (now - appliedAt < 2000 || isRadio(p)) return
        val cur = p.currentMediaItem?.mediaId ?: return
        val changed = cur != s.current || p.playWhenReady != s.playing || abs(pos - expected) > 3
        if (!changed) return
        appliedAt = now
        val (ids, idx) = localQueue(p)
        val playing = p.playWhenReady
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api().jamUpdate(c, ids, idx, pos, playing) } }
                .onSuccess { state = it; version = it.version }
        }
    }
}
