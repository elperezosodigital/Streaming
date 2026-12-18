package cr.ticovibes.app.data

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import java.net.Inet4Address
import java.net.NetworkInterface

/**
 * Por dónde hablamos con el servidor ahora mismo: la dirección de la casa o la de internet
 * (Cloudflare, solo música). Es global para que toda la app use la misma.
 */
object Route {
    /** Dirección elegida en la última prueba ("" = la guardada en Ajustes). */
    var active by mutableStateOf("")
    /** true = por internet (Cloudflare): solo música. */
    var away by mutableStateOf(false)
}

/** Ajustes, usuario y progreso de reproducción guardados en el dispositivo. */
class Prefs(context: Context) {
    private val ctx = context.applicationContext
    private val sp = ctx.getSharedPreferences("ticovibes", Context.MODE_PRIVATE)

    /** El progreso local se guarda aparte para cada usuario. */
    private val ps get() = ctx.getSharedPreferences("progreso_" + (userId.ifBlank { "general" }), Context.MODE_PRIVATE)

    /** Cómo le gusta ver a la persona (viene de su perfil en el servidor; copia local para sin conexión). */
    var videoPrefs: VideoPrefs
        get() = VideoPrefs.fromJson(sp.getString("videoPrefs_" + userId, null)?.let { runCatching { org.json.JSONObject(it) }.getOrNull() })
        set(v) = sp.edit().putString("videoPrefs_" + userId, v.toJson().toString()).apply()

    /** La dirección escrita en Ajustes (normalmente la de la casa). */
    var server: String
        get() = sp.getString("server", "") ?: ""
        set(v) { sp.edit().putString("server", v).apply(); rememberServer(v) }

    /** Dirección de internet (solo música) que el servidor anuncia; se usa fuera de casa. */
    var awayServer: String
        get() = sp.getString("awayServer", "") ?: ""
        set(v) = sp.edit().putString("awayServer", v).apply()

    /**
     * Todas las direcciones con todo el contenido que han funcionado: la de la casa, la de Tailscale
     * (nombre .ts.net o IP 100.x), las que se escribieron en Ajustes… Se prueban todas a la vez.
     */
    var knownServers: List<String>
        get() = (sp.getString("knownServers", "") ?: "").split('\n').filter { it.isNotBlank() }
        set(v) = sp.edit().putString("knownServers", v.distinct().take(8).joinToString("\n")).apply()

    fun rememberServer(url: String) {
        if (url.isBlank() || url == awayServer) return
        knownServers = listOf(Api.normalize(url)) + knownServers
    }

    /** La dirección que se usa ahora (elegida por [pickRoute]). */
    val activeServer get() = Route.active.ifBlank { server }

    /** Direcciones de la casa (Wi-Fi/cable) que anuncia el servidor: se prueban primero. */
    var lanServers: List<String>
        get() = (sp.getString("lanServers", "") ?: "").split('\n').filter { it.isNotBlank() }
        set(v) = sp.edit().putString("lanServers", v.distinct().take(3).joinToString("\n")).apply()

    /**
     * Guarda lo que anuncia el servidor; true si apareció una dirección nueva (de la casa o de
     * Tailscale) que hay que probar: así, si el servidor se muda, la app la encuentra sola.
     */
    private fun learn(info: Api.Companion.Probe): Boolean {
        if (info.publicUrl.isNotBlank()) awayServer = Api.normalize(info.publicUrl)
        val priv = info.privateUrl.takeIf { it.isNotBlank() }?.let { Api.normalize(it) }
        val privNueva = priv != null && priv != awayServer && priv !in knownServers
        if (priv != null) rememberServer(priv)
        val lan = info.lanUrls.map { Api.normalize(it) }
        val nueva = lan.any { it !in lanServers }
        if (lan.isNotEmpty()) lanServers = lan
        return nueva || privNueva
    }

    /**
     * La dirección escrita en Ajustes ya no contesta pero otra con todo el contenido sí (p. ej. el
     * servidor se mudó de PC): se guarda la nueva en Ajustes y se olvida la vieja.
     */
    private fun adoptServer(nueva: String, vieja: String) {
        if (nueva == vieja || nueva == awayServer) return
        sp.edit().putString("server", nueva).apply()
        knownServers = listOf(nueva) + knownServers.filter { it != vieja && it != nueva }
    }

    /**
     * Elige por dónde hablar con el servidor: prueba a la vez la casa (lo que anuncia el servidor),
     * la dirección de Ajustes y las demás conocidas (Tailscale…), y usa la primera de la lista que
     * conteste; si ninguna, la de internet (solo música). Si el servidor anuncia una dirección nueva
     * que no se había probado, se prueba enseguida otra vez. Si no contesta nada (ni internet), se
     * busca TicoVibes en la red de la casa por si el servidor cambió de dirección.
     */
    suspend fun pickRoute(): Unit = coroutineScope {
        if (server.isBlank()) return@coroutineScope
        var scanned = false
        repeat(3) {
            val written = Api.normalize(server)
            val list = (lanServers + written + knownServers).distinct().filter { it != awayServer }
            val answers = list.map { url -> async(Dispatchers.IO) { url to Api.probe(url) } }.awaitAll()
            val hit = answers.firstOrNull { it.second != null }
            if (hit != null) {
                val nueva = learn(hit.second!!)
                Route.active = hit.first; Route.away = false
                if (answers.none { it.first == written && it.second != null }) adoptServer(hit.first, written)
                if (!nueva || hit.first in lanServers) return@coroutineScope
            } else {
                val out = awayServer.takeIf { it.isNotBlank() }?.let { a -> withContext(Dispatchers.IO) { Api.probe(a, 6000) }?.let { a to it } }
                if (out != null) {
                    val nueva = learn(out.second)
                    Route.active = out.first; Route.away = true
                    if (!nueva) return@coroutineScope
                    return@repeat
                }
                if (!scanned) {
                    scanned = true
                    val found = scanLan()
                    if (found != null) { learn(found.second); rememberServer(found.first); return@repeat }
                }
                Route.active = ""; Route.away = false; return@coroutineScope // sin conexión: lo descargado
            }
        }
    }

    /**
     * Busca TicoVibes en la red de la casa (192.168.x.1–254, puerto 8080). Solo se usa cuando
     * ninguna dirección conocida contesta. Devuelve la primera que conteste como TicoVibes.
     */
    private suspend fun scanLan(): Pair<String, Api.Companion.Probe>? = coroutineScope {
        val prefixes = runCatching {
            NetworkInterface.getNetworkInterfaces().toList()
                .filter { it.isUp && !it.isLoopback }
                .flatMap { it.inetAddresses.toList() }
                .filterIsInstance<Inet4Address>()
                .mapNotNull { it.hostAddress }
                .filter { ip ->
                    val (a, b) = ip.split('.').mapNotNull { it.toIntOrNull() }.let { (it + 0 + 0).take(2) }
                    (a == 192 && b == 168) || a == 10 || (a == 172 && b in 16..31)
                }
                .map { it.substringBeforeLast('.') }
                .distinct().take(2)
        }.getOrDefault(emptyList())
        if (prefixes.isEmpty()) return@coroutineScope null
        val gate = Semaphore(48)
        val found = CompletableDeferred<Pair<String, Api.Companion.Probe>?>()
        val jobs = prefixes.flatMap { p -> (1..254).map { "http://$p.$it:${Api.DEFAULT_PORT}" } }.map { url ->
            launch(Dispatchers.IO) {
                gate.withPermit {
                    if (!found.isCompleted) Api.probe(url, 700, strict = true)?.let { found.complete(url to it) }
                }
            }
        }
        launch { jobs.joinAll(); found.complete(null) }
        val r = found.await()
        coroutineContext.cancelChildren()
        r
    }

    /** Contraseña de servidores viejos sin usuarios (Basic auth). */
    var password: String
        get() = sp.getString("password", "") ?: ""
        set(v) = sp.edit().putString("password", v).apply()

    var token: String
        get() = sp.getString("token", "") ?: ""
        set(v) = sp.edit().putString("token", v).apply()

    var userId: String
        get() = sp.getString("userId", "") ?: ""
        set(v) = sp.edit().putString("userId", v).apply()

    var userName: String
        get() = sp.getString("userName", "") ?: ""
        set(v) = sp.edit().putString("userName", v).apply()

    var avatar: String
        get() = sp.getString("avatar", "") ?: ""
        set(v) = sp.edit().putString("avatar", v).apply()

    var isAdmin: Boolean
        get() = sp.getBoolean("isAdmin", false)
        set(v) = sp.edit().putBoolean("isAdmin", v).apply()

    /** Tema del usuario actual (copia local; el servidor guarda el oficial). */
    var theme: String
        get() = sp.getString("theme_$userId", "") ?: ""
        set(v) = sp.edit().putString("theme_$userId", v).apply()

    /** Artistas, Álbumes, Canciones y Dolby Atmos: toda la música del servidor (true) o solo «Mi biblioteca».
     *  Pedido de Hernan (2026-12-18), igual que en el iPhone. */
    var musicListsAll: Boolean
        get() = sp.getBoolean("musicListsAll", true)
        set(v) = sp.edit().putBoolean("musicListsAll", v).apply()

    /** Descargas inteligentes (como Netflix): al terminar un episodio descargado se borra y baja el siguiente. */
    var smartDownloads: Boolean
        get() = sp.getBoolean("smartDownloads", true)
        set(v) = sp.edit().putBoolean("smartDownloads", v).apply()

    /** Última calidad elegida para descargar videos. */
    var downloadQuality: String
        get() = sp.getString("downloadQuality", "720") ?: "720"
        set(v) = sp.edit().putString("downloadQuality", v).apply()

    /** Calidad máxima fuera de casa que puso el administrador ("" = sin tope). Se refresca al abrir la app. */
    var maxQuality: String
        get() = sp.getString("maxQuality", "") ?: ""
        set(v) = sp.edit().putString("maxQuality", v).apply()

    /** Calidad al reproducir video: original | 1080 | 720 | 480 (se recuerda la última elegida). */
    var playQuality: String
        get() = sp.getString("playQuality", "original") ?: "original"
        set(v) = sp.edit().putString("playQuality", v).apply()

    val isConfigured get() = server.isNotBlank()
    val isLoggedIn get() = token.isNotBlank()

    fun saveLogin(login: Login) {
        token = login.token
        userId = login.user.id
        userName = login.user.name
        isAdmin = login.user.isAdmin
        avatar = login.user.avatar ?: ""
        if (login.user.theme != null) theme = login.user.theme
    }

    fun logout() {
        token = ""; userId = ""; userName = ""; isAdmin = false; avatar = ""
    }

    /** Mi lista (Fire TV, como en Netflix): "m:<id>" para películas y "s:<serie>" para series, lo último primero. */
    var myList: List<String>
        get() = (sp.getString("milista_$userId", "") ?: "").split('\n').filter { it.isNotBlank() }
        set(v) = sp.edit().putString("milista_$userId", v.joinToString("\n")).apply()

    /** Nombre de este aparato para Siri y Alexa ("Sala", "Cuarto"…). Vacío = apagado. */
    var deviceName: String
        get() = sp.getString("deviceName", "") ?: ""
        set(v) = sp.edit().putString("deviceName", v).apply()

    fun api() = Api(activeServer, password, token)

    fun position(id: String): Long = ps.getLong("pos_$id", 0L)
    fun duration(id: String): Long = ps.getLong("dur_$id", 0L)

    /** Fracción vista (0..1) para dibujar la barrita de progreso. */
    fun progress(id: String): Float {
        val d = duration(id)
        return if (d > 0) (position(id).toFloat() / d).coerceIn(0f, 1f) else 0f
    }

    fun savePosition(id: String, positionMs: Long, durationMs: Long) {
        val e = ps.edit()
        if (durationMs > 0 && positionMs > durationMs * 0.95) {
            // Terminado: se quita de "Continuar viendo".
            e.remove("pos_$id").remove("dur_$id").remove("seen_$id").putBoolean("done_$id", true)
                .putLong("doneAt_$id", System.currentTimeMillis())
        } else if (positionMs > 15_000) {
            e.putLong("pos_$id", positionMs).putLong("seen_$id", System.currentTimeMillis())
            if (durationMs > 0) e.putLong("dur_$id", durationMs)
        }
        e.remove("hid_$id") // si lo vuelve a ver, regresa a «Continuar viendo»
        e.apply()
    }

    // ----- Versión elegida de un título (4K, doblada…): por película o por serie -----
    fun versionKey(it: MediaItem): String = "ver_" + (it.seriesKey ?: it.id)
    fun versionPref(key: String): String? = ps.getString(key, null)
    fun setVersionPref(key: String, label: String?) {
        if (label == null) ps.edit().remove(key).apply() else ps.edit().putString(key, label).apply()
    }
    /** La versión que se toca: la elegida, o la mejor (la primera). Si ya es una versión suelta, esa misma. */
    fun preferredVersion(it: MediaItem): MediaItem {
        if (it.versions.size < 2) return it
        val label = versionPref(versionKey(it))
        return it.versions.firstOrNull { v -> v.versionLabel == label } ?: it.versions.first()
    }

    /** «Quitar de Continuar viendo»: se esconde de la fila, pero el minuto se guarda. */
    fun hideFromContinue(ids: List<String>) {
        val e = ps.edit()
        ids.forEach { e.putBoolean("hid_$it", true) }
        e.apply()
    }

    /** Mezcla el progreso del servidor (otros dispositivos) con el local; gana el más reciente. */
    fun applyServer(server: Map<String, ServerProgress>) {
        val e = ps.edit()
        for ((id, p) in server) {
            val localWhen = maxOf(ps.getLong("seen_$id", 0L), ps.getLong("doneAt_$id", 0L))
            if (p.updatedAt <= localWhen) continue
            if (p.hidden) e.putBoolean("hid_$id", true) else e.remove("hid_$id")
            if (p.finished) {
                e.remove("pos_$id").remove("dur_$id").remove("seen_$id").putBoolean("done_$id", true).putLong("doneAt_$id", p.updatedAt)
            } else if (p.t > 0) {
                e.putLong("pos_$id", p.t * 1000).putLong("seen_$id", p.updatedAt)
                if (p.duration > 0) e.putLong("dur_$id", p.duration * 1000)
            }
        }
        e.apply()
    }

    /** Progreso visto sin conexión, pendiente de mandar al servidor. */
    fun queueProgress(id: String, t: Long, duration: Long, updatedAt: Long) {
        ps.edit().putString("pend_$id", "$t,$duration,$updatedAt").apply()
    }

    /** Manda lo pendiente; lo que el servidor acepta se borra de la cola. */
    fun flushProgress(api: Api) {
        ps.all.filterKeys { it.startsWith("pend_") }.forEach { (k, v) ->
            val (t, d, u) = (v as? String)?.split(",")?.mapNotNull { it.toLongOrNull() }?.takeIf { it.size == 3 } ?: return@forEach
            if (api.saveProgressBlocking(k.removePrefix("pend_"), t, d, u)) ps.edit().remove(k).apply()
        }
    }

    fun isWatched(id: String) = ps.getBoolean("done_$id", false)

    /** Ids con progreso a medias, del más reciente al más viejo. */
    fun continueWatching(): List<String> =
        ps.all.keys.filter { it.startsWith("seen_") }
            .map { it.removePrefix("seen_") }
            .filter { !ps.getBoolean("hid_$it", false) }
            .sortedByDescending { ps.getLong("seen_$it", 0L) }
}
