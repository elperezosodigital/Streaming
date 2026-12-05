package cr.ticovibes.app.data

import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class ServerProgress(val t: Long, val duration: Long, val finished: Boolean, val updatedAt: Long)

class AuthException : Exception("Contraseña incorrecta")

/** Cliente del servidor TicoVibes (src/server.js). */
class Api(serverUrl: String, private val password: String) {

    val baseUrl: String = normalize(serverUrl)

    /** El servidor solo revisa la contraseña de Basic auth; el usuario puede ser cualquiera. */
    val authHeader: String? =
        if (password.isEmpty()) null
        else "Basic " + Base64.encodeToString("ticovibes:$password".toByteArray(), Base64.NO_WRAP)

    val headers: Map<String, String> get() = authHeader?.let { mapOf("Authorization" to it) } ?: emptyMap()

    suspend fun library(): Library = Library.fromJson(getJson("/api/library"))

    suspend fun rescan() { request("/api/rescan", "POST") }

    /** Duración en segundos (requiere ffmpeg en el servidor), o null. */
    suspend fun duration(id: String): Double? =
        runCatching { getJson("/api/info/$id").optDouble("duration").takeIf { !it.isNaN() } }.getOrNull()

    /**
     * URL para reproducir. La app usa ExoPlayer, que lee MKV directo sin convertir.
     * SUPOSICIÓN: el servidor acepta ?direct=1 para mandar el archivo original con Range aunque sea
     * mkv/avi. Si no lo soporta, igual responde con la versión convertida por ffmpeg.
     */
    fun streamUrl(item: MediaItem, direct: Boolean = true, startSeconds: Long = 0): String = buildString {
        append("$baseUrl/stream/${item.id}")
        if (item.needsTranscode) {
            if (direct) append("?direct=1") else if (startSeconds > 0) append("?t=$startSeconds")
        }
    }

    fun posterUrl(item: MediaItem): String? = item.poster?.let { if (it.startsWith("http")) it else baseUrl + it }

    fun absolute(path: String?): String? = path?.let { if (it.startsWith("http")) it else baseUrl + it }

    /** Póster de una serie (el servidor usa el del primer episodio si no hay). */
    fun showPosterUrl(showId: String): String = "$baseUrl/art/$showId"

    /** Subtítulo convertido a WebVTT por el servidor. */
    fun subtitleUrl(itemId: String, index: Int): String = "$baseUrl/api/subs/$itemId/$index"

    /** Progreso guardado en el servidor: id -> (segundos, duración, terminado, cuándo). */
    suspend fun progress(): Map<String, ServerProgress> {
        val o = getJson("/api/progress")
        return o.keys().asSequence().associateWith { id ->
            val p = o.getJSONObject(id)
            ServerProgress(p.optDouble("t", 0.0).toLong(), p.optDouble("duration", 0.0).toLong(),
                p.optBoolean("finished"), p.optLong("updatedAt"))
        }
    }

    /** Guarda el minuto en el servidor para seguir en otro dispositivo. Bloquea: llamar fuera del hilo principal. */
    fun saveProgressBlocking(id: String, seconds: Long, durationSec: Long) {
        runCatching {
            val conn = URL("$baseUrl/api/progress/$id").openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "POST"
                conn.connectTimeout = 5000
                conn.readTimeout = 5000
                conn.doOutput = true
                authHeader?.let { conn.setRequestProperty("Authorization", it) }
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write("""{"t":$seconds,"duration":$durationSec}""".toByteArray()) }
                conn.responseCode
            } finally {
                conn.disconnect()
            }
        }
    }

    private suspend fun getJson(path: String) = JSONObject(request(path, "GET"))

    private suspend fun request(path: String, method: String): String = withContext(Dispatchers.IO) {
        val conn = URL(baseUrl + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 6000
            conn.readTimeout = 60000
            authHeader?.let { conn.setRequestProperty("Authorization", it) }
            conn.setRequestProperty("Accept", "application/json")
            if (method == "POST") { conn.doOutput = true; conn.outputStream.close() }
            when (val code = conn.responseCode) {
                401 -> throw AuthException()
                in 200..299 -> conn.inputStream.bufferedReader().use { it.readText() }
                else -> throw Exception("El servidor respondió $code")
            }
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        const val DEFAULT_PORT = 8080

        /** "192.168.1.10" -> "http://192.168.1.10:8080" */
        fun normalize(input: String): String {
            var s = input.trim().trimEnd('/')
            if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://$s"
            val hostPart = s.substringAfter("://").substringBefore('/')
            if (!hostPart.contains(':')) {
                val scheme = s.substringBefore("://")
                val rest = s.substringAfter("://").substringAfter('/', "")
                s = "$scheme://$hostPart:$DEFAULT_PORT" + if (rest.isNotEmpty()) "/$rest" else ""
            }
            return s
        }
    }
}
