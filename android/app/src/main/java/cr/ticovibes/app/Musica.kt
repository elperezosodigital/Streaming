package cr.ticovibes.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import cr.ticovibes.app.data.CloudQueueState
import cr.ticovibes.app.data.MusicPin
import cr.ticovibes.app.data.PlaylistFolder
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.SmartOptions
import cr.ticovibes.app.data.SmartPlaylist
import cr.ticovibes.app.data.changeFolder
import cr.ticovibes.app.data.cloudQueues
import cr.ticovibes.app.data.createFolder
import cr.ticovibes.app.data.fiestaMic
import cr.ticovibes.app.data.fiestaMicChunk
import cr.ticovibes.app.data.folders
import cr.ticovibes.app.data.lyricsPronunciation
import cr.ticovibes.app.data.lyricsTranslation
import cr.ticovibes.app.data.pins
import cr.ticovibes.app.data.saveCloudQueue
import cr.ticovibes.app.data.smartOptions
import cr.ticovibes.app.data.smartPlaylists
import cr.ticovibes.app.data.togglePin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

// Lo nuevo de la música en Android (igual que el iPhone: Core/Musica.swift). Las pantallas están en ui/MusicaUi.kt.

/**
 * Seguir escuchando en otro aparato: cada 30 s (y al pausar) se guarda en el servidor la fila, la canción y el
 * minuto. Al abrir Música en otro aparato sale «Seguir donde ibas en …».
 */
@OptIn(UnstableApi::class)
object CloudQueue {
    /** La fila de otro aparato que se ofrece seguir (null = nada que ofrecer). */
    var offer by mutableStateOf<CloudQueueState?>(null)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var lastPush = 0L
    private var lastSig = ""

    private fun sp(ctx: Context) = ctx.applicationContext.getSharedPreferences("musica", Context.MODE_PRIVATE)

    fun deviceId(ctx: Context): String {
        sp(ctx).getString("cloudDeviceId", null)?.let { return it }
        val id = java.util.UUID.randomUUID().toString().replace("-", "").take(16)
        sp(ctx).edit().putString("cloudDeviceId", id).apply()
        return id
    }

    private fun deviceLabel(ctx: Context): String {
        Prefs(ctx).deviceName.takeIf { it.isNotBlank() }?.let { return it }
        val tablet = ctx.resources.configuration.smallestScreenWidthDp >= 600
        return if (tablet) "Tablet Android" else "Celular Android"
    }

    /** Guarda la fila de música en el servidor (si cambió o pasaron 30 s; [force] al pausar). */
    fun push(ctx: Context, p: Player, force: Boolean) {
        val app = ctx.applicationContext
        val prefs = Prefs(app)
        if (!prefs.isLoggedIn || LastQueue.isTv(app)) return
        val cur = p.currentMediaItem ?: return
        val lib = RemoteControl.library ?: return
        val audio = lib.items.filter { it.isAudio }.mapTo(HashSet()) { it.id }
        if (cur.mediaId !in audio) return // radio, libros y podcasts no
        val ids = (0 until p.mediaItemCount).map { p.getMediaItemAt(it).mediaId }.filter { it in audio }
        val idx = ids.indexOf(cur.mediaId).coerceAtLeast(0)
        val sig = "${ids.size}:${cur.mediaId}"
        val now = System.currentTimeMillis()
        if (!force && sig == lastSig && now - lastPush < 30_000) return
        lastSig = sig
        lastPush = now
        // Filas enormes (aleatorio de todo): un tramo alrededor de la que suena.
        val from = (idx - 50).coerceAtLeast(0)
        val part = ids.subList(from, minOf(ids.size, from + 500))
        val body = JSONObject().put("deviceId", deviceId(app)).put("device", deviceLabel(app)).put("ids", JSONArray(part))
            .put("index", idx - from).put("position", p.currentPosition / 1000.0).put("shuffled", p.shuffleModeEnabled).put("playing", p.isPlaying)
        val api = prefs.api()
        scope.launch { runCatching { api.saveCloudQueue(body) } }
    }

    /** Lo engancha MusicService: al cambiar de canción, al pausar y cada 30 s mientras suena. */
    fun watch(ctx: Context, p: ExoPlayer) {
        val app = ctx.applicationContext
        p.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) = push(app, p, false)
            override fun onIsPlayingChanged(isPlaying: Boolean) { if (!isPlaying) push(app, p, true) }
        })
        val main = Handler(Looper.getMainLooper())
        main.post(object : Runnable {
            override fun run() {
                if (p.isPlaying) push(app, p, false)
                main.postDelayed(this, 30_000)
            }
        })
    }

    /** ¿Hay una fila de otro aparato para ofrecer? Solo si aquí no está sonando nada. */
    suspend fun check(ctx: Context) {
        val app = ctx.applicationContext
        if (MusicService.instance?.currentMediaItem != null) { offer = null; return }
        val r = runCatching { Prefs(app).api().cloudQueues(deviceId(app)) }.getOrNull()
        val c = r?.cola?.takeIf { r.otroAparato }
        offer = c?.takeIf { sp(app).getString("cloudQueueSeen", "") != (it.at ?: 0.0).toString() }
    }

    fun dismiss(ctx: Context) {
        offer?.at?.let { sp(ctx).edit().putString("cloudQueueSeen", it.toString()).apply() }
        offer = null
    }

    /** Sigue esa fila aquí: las mismas canciones, la misma y por el mismo minuto. */
    fun resume(ctx: Context, c: CloudQueueState, play: (List<cr.ticovibes.app.data.MediaItem>, Int) -> Unit) {
        offer = null
        val lib = RemoteControl.library ?: return
        val songs = c.ids.mapNotNull { lib.byId(it) }.filter { it.isAudio }
        if (songs.isEmpty()) return
        val want = c.ids.getOrNull(c.index)
        val start = songs.indexOfFirst { it.id == want }.coerceAtLeast(0)
        play(songs, start)
        val pos = c.position ?: 0.0
        if (songs[start].id != want || pos <= 3) return
        // El reproductor arranca aparte: se espera a que suene esa canción y se va al minuto.
        scope.launch {
            repeat(40) {
                kotlinx.coroutines.delay(250)
                val p = MusicService.instance
                if (p != null && p.currentMediaItem?.mediaId == want && p.playbackState == Player.STATE_READY) {
                    p.seekTo((pos * 1000).toLong())
                    return@launch
                }
            }
        }
    }
}

/** Fijados, carpetas e inteligentes (se ven en varias pantallas). */
object MusicaStore {
    var pins by mutableStateOf<List<MusicPin>>(emptyList())
    var folders by mutableStateOf<List<PlaylistFolder>>(emptyList())
    var smart by mutableStateOf<List<SmartPlaylist>>(emptyList())
    var smartOptions by mutableStateOf<SmartOptions?>(null)

    suspend fun loadPins(api: cr.ticovibes.app.data.Api) { runCatching { api.pins() }.onSuccess { pins = it } }
    suspend fun loadFolders(api: cr.ticovibes.app.data.Api) { runCatching { api.folders() }.onSuccess { folders = it } }
    suspend fun loadSmart(api: cr.ticovibes.app.data.Api) {
        runCatching { api.smartPlaylists() }.onSuccess { smart = it }
        if (smartOptions == null) runCatching { api.smartOptions() }.onSuccess { smartOptions = it }
    }
    fun isPinned(p: MusicPin) = pins.any { it.key == p.key }
    /** Fija o quita; devuelve el error (p. ej. «hasta 6») o null. */
    suspend fun togglePin(api: cr.ticovibes.app.data.Api, p: MusicPin): String? =
        runCatching { api.togglePin(p) }.fold({ pins = it; null }, { it.message ?: "No se pudo" })
    fun folderOf(playlistId: String) = folders.firstOrNull { playlistId in it.playlists }
    /** Mueve una playlist a una carpeta (null = sin carpeta). */
    suspend fun move(api: cr.ticovibes.app.data.Api, playlistId: String, to: PlaylistFolder?) {
        runCatching {
            if (to != null) folders = api.changeFolder(to.id, playlists = to.playlists.filter { it != playlistId } + playlistId)
            else folderOf(playlistId)?.let { cur -> folders = api.changeFolder(cur.id, playlists = cur.playlists.filter { it != playlistId }) }
        }
    }
    suspend fun createFolder(api: cr.ticovibes.app.data.Api, name: String, playlistId: String? = null) {
        runCatching { api.createFolder(name, listOfNotNull(playlistId)) }.onSuccess { folders = it }
    }
}

/** Traducción o pronunciación debajo de cada línea de la letra. */
object LyricsExtras {
    /** "traduccion" | "pronunciacion" | null (apagado). */
    var mode by mutableStateOf<String?>(null)
    val lines = mutableStateMapOf<String, List<String>>()
    var note by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)

    fun sub(songId: String, i: Int, original: String): String? {
        val m = mode ?: return null
        val l = lines["$songId|$m"]?.getOrNull(i) ?: return null
        return l.takeIf { it.isNotEmpty() && it != original }
    }

    suspend fun toggle(api: cr.ticovibes.app.data.Api, m: String, songId: String) {
        if (mode == m) { mode = null; note = null; return }
        mode = m
        if (lines.containsKey("$songId|$m")) return
        busy = true
        try {
            val r = if (m == "traduccion") api.lyricsTranslation(songId) else api.lyricsPronunciation(songId)
            if (r.found && r.lines.isNotEmpty()) {
                lines["$songId|$m"] = r.lines
                note = if (m == "traduccion")
                    "Traducida al ${if (r.to == "en") "inglés" else "español"}${when (r.source) { "libre" -> " con LibreTranslate"; "deepl" -> " con DeepL"; else -> "" }}."
                else "Pronunciación del ${if (r.lang == "ko") "coreano" else "japonés"}${if (r.kanji) ". Los kanji se dejan como están." else "."}"
            } else {
                mode = null
                note = if (m == "traduccion") "No se pudo traducir." else "Esta letra no está en japonés ni en coreano: se lee tal cual."
            }
        } catch (e: Exception) {
            mode = null
            note = e.message ?: "No se pudo"
        } finally {
            busy = false
        }
    }
}

/**
 * Micrófono para la fiesta: graba la voz a 16 kHz mono de 16 bits y la manda al servidor en pedacitos de
 * ~250 ms; la tele (la página web) la mezcla con la música sin voz.
 */
object FiestaMic {
    var on by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var job: Job? = null
    private var code: String? = null

    fun hasPermission(ctx: Context) = ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    @android.annotation.SuppressLint("MissingPermission")
    fun start(ctx: Context, code: String) {
        if (on) return
        if (!hasPermission(ctx)) { error = "Dele permiso al micrófono a TicoVibes."; return }
        val api = Prefs(ctx.applicationContext).api()
        error = null
        on = true
        this.code = code
        job = scope.launch {
            try {
                api.fiestaMic(code, true)
                val rate = 16000
                val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
                val rec = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 8000) * 2)
                if (rec.state != AudioRecord.STATE_INITIALIZED) throw Exception("No se pudo abrir el micrófono")
                rec.startRecording()
                try {
                    val buf = ByteArray(8000) // ~250 ms
                    while (isActive && on) {
                        var got = 0
                        while (got < buf.size && isActive && on) {
                            val n = rec.read(buf, got, buf.size - got)
                            if (n <= 0) break
                            got += n
                        }
                        if (got > 0) { val chunk = buf.copyOf(got); launch { runCatching { api.fiestaMicChunk(code, chunk) } } }
                    }
                } finally {
                    runCatching { rec.stop() }
                    rec.release()
                }
            } catch (e: Exception) {
                error = "No se pudo usar el micrófono: ${e.message}"
                on = false
                runCatching { api.fiestaMic(code, false) }
            }
        }
    }

    fun stop(ctx: Context) {
        if (!on) return
        on = false
        job?.cancel()
        job = null
        val c = code ?: return
        code = null
        val api = Prefs(ctx.applicationContext).api()
        scope.launch { runCatching { api.fiestaMic(c, false) } }
    }
}
