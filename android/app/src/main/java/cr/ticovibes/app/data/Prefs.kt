package cr.ticovibes.app.data

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Por dónde hablamos con el servidor ahora mismo: la dirección de la casa o la de internet
 * (Cloudflare, solo música). Es global para que toda la app use la misma.
 */
object Route {
    var away by mutableStateOf(false)
}

/** Ajustes, usuario y progreso de reproducción guardados en el dispositivo. */
class Prefs(context: Context) {
    private val ctx = context.applicationContext
    private val sp = ctx.getSharedPreferences("ticovibes", Context.MODE_PRIVATE)

    /** El progreso local se guarda aparte para cada usuario. */
    private val ps get() = ctx.getSharedPreferences("progreso_" + (userId.ifBlank { "general" }), Context.MODE_PRIVATE)

    var server: String
        get() = sp.getString("server", "") ?: ""
        set(v) = sp.edit().putString("server", v).apply()

    /** Dirección de internet (solo música) que el servidor anuncia; se usa fuera de casa. */
    var awayServer: String
        get() = sp.getString("awayServer", "") ?: ""
        set(v) = sp.edit().putString("awayServer", v).apply()

    /** La dirección que se usa ahora: la de la casa, o la de internet si la casa no contesta. */
    val activeServer get() = if (Route.away && awayServer.isNotBlank()) awayServer else server

    /**
     * Prueba la casa (2,5 s). Si contesta, se usa y se guarda su dirección de internet;
     * si no, se pasa a la de internet. Llamar fuera del hilo principal.
     */
    fun pickRoute() {
        if (server.isBlank()) return
        val home = Api.probe(server)
        if (home != null) {
            if (home.isNotBlank()) awayServer = home
            Route.away = false
        } else if (awayServer.isNotBlank()) {
            Route.away = Api.probe(awayServer, 6000) != null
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
