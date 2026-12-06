package cr.ticovibes.app.data

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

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

    /** Guarda lo que anuncia el servidor; true si apareció una dirección de la casa nueva. */
    private fun learn(info: Api.Companion.Probe): Boolean {
        if (info.publicUrl.isNotBlank()) awayServer = Api.normalize(info.publicUrl)
        if (info.privateUrl.isNotBlank()) rememberServer(info.privateUrl)
        val lan = info.lanUrls.map { Api.normalize(it) }
        val nueva = lan.any { it !in lanServers }
        if (lan.isNotEmpty()) lanServers = lan
        return nueva
    }

    /**
     * Elige por dónde hablar con el servidor: prueba a la vez la casa (lo que anuncia el servidor),
     * la dirección de Ajustes y las demás conocidas (Tailscale…), y usa la primera de la lista que
     * conteste; si ninguna, la de internet (solo música). Si el servidor anuncia una dirección de la
     * casa que no se había probado, se prueba enseguida otra vez.
     */
    suspend fun pickRoute(): Unit = coroutineScope {
        if (server.isBlank()) return@coroutineScope
        repeat(2) {
            val list = (lanServers + Api.normalize(server) + knownServers).distinct().filter { it != awayServer }
            val answers = list.map { url -> async(Dispatchers.IO) { url to Api.probe(url) } }.awaitAll()
            val hit = answers.firstOrNull { it.second != null }
            if (hit != null) {
                val nueva = learn(hit.second!!)
                Route.active = hit.first; Route.away = hit.first == awayServer
                if (!nueva || hit.first in lanServers) return@coroutineScope
            } else {
                val out = awayServer.takeIf { it.isNotBlank() }?.let { a -> withContext(Dispatchers.IO) { Api.probe(a, 6000) }?.let { a to it } }
                if (out == null) { Route.active = ""; Route.away = false; return@coroutineScope } // sin conexión: lo descargado
                val nueva = learn(out.second)
                Route.active = out.first; Route.away = true
                if (!nueva) return@coroutineScope
            }
        }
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

    /** Última calidad elegida para descargar videos. */
    var downloadQuality: String
        get() = sp.getString("downloadQuality", "720") ?: "720"
        set(v) = sp.edit().putString("downloadQuality", v).apply()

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
        e.apply()
    }

    /** Mezcla el progreso del servidor (otros dispositivos) con el local; gana el más reciente. */
    fun applyServer(server: Map<String, ServerProgress>) {
        val e = ps.edit()
        for ((id, p) in server) {
            val localWhen = maxOf(ps.getLong("seen_$id", 0L), ps.getLong("doneAt_$id", 0L))
            if (p.updatedAt <= localWhen) continue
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
            .sortedByDescending { ps.getLong("seen_$it", 0L) }
}
