package cr.ticovibes.app.data

import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class NotFoundException : Exception("No existe")
class ApiHttpException(val status: Int, message: String) : Exception(message)

data class ServerProgress(val t: Long, val duration: Long, val finished: Boolean, val updatedAt: Long, val hidden: Boolean = false)

class AuthException(val needsLogin: Boolean = false) : Exception("Contraseña incorrecta")

/** Verificación en dos pasos: el PIN está bien, pero falta (o está mal) el código de la app autenticadora. */
class NeedsCodeException(message: String) : Exception(message)

/** Perfil para la pantalla "¿Quién está viendo?". */
data class UserProfile(
    val id: String, val name: String, val color: String?, val theme: String?, val isAdmin: Boolean, val hasPin: Boolean,
    val avatar: String? = null, // ruta relativa /api/users/<id>/avatar?v=…, pública
    val kids: Int = 0, // perfil infantil: edad máxima (7, 12 o 16); 0 = adulto
    // Al entrar: le falta el correo o el PIN (sale la ventana para ponerlos). Solo viene en el usuario propio.
    val needsEmail: Boolean = false,
    val needsPin: Boolean = false,
    // Calidad máxima fuera de casa que puso el administrador ("1080", "720", "480") o null.
    val maxQuality: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = UserProfile(
            o.getString("id"), o.optString("name"), o.optStringOrNull("color"), o.optStringOrNull("theme"),
            o.optBoolean("isAdmin"), o.optBoolean("hasPin"), o.optStringOrNull("avatar"), o.optInt("kids", 0),
            o.optBoolean("needsEmail"), o.optBoolean("needsPin"), o.optStringOrNull("calidadMaxima"),
        )
    }
}

/** Amigos: solo ellos ven lo tuyo. Solicitudes que llegaron (con quién la manda) y que mandé (con el correo). */
data class FriendRequest(val id: String, val user: UserProfile?, val email: String?)
data class Friends(val friends: List<UserProfile>, val incoming: List<FriendRequest>, val outgoing: List<FriendRequest>, val message: String? = null) {
    companion object {
        fun fromJson(o: JSONObject): Friends {
            fun reqs(k: String) = o.optJSONArray(k)?.let { a -> (0 until a.length()).map { i -> a.getJSONObject(i) } }.orEmpty()
                .map { r -> FriendRequest(r.getString("id"), r.optJSONObject("user")?.let { UserProfile.fromJson(it) }, r.optStringOrNull("email")) }
            val fr = o.optJSONArray("friends")?.let { a -> (0 until a.length()).map { UserProfile.fromJson(a.getJSONObject(it)) } }.orEmpty()
            return Friends(fr, reqs("incoming"), reqs("outgoing"), o.optStringOrNull("message"))
        }
    }
}

data class Login(val token: String, val user: UserProfile)

/** Emisora de radio en vivo. */
data class Station(val id: String, val name: String, val tags: List<String>, val logo: String?, val stream: String,
                   /** La emisora también transmite video (en su canal de YouTube). */
                   val video: Boolean = false) {
    val tagline: String get() = tags.take(3).joinToString(" · ").ifEmpty { "Radio en vivo" }
}

/** Qué tipo de servidor es: con usuarios, recién instalado (sin usuarios) o viejo (sin cuentas). */
sealed interface ServerKind {
    data class Profiles(val users: List<UserProfile>) : ServerKind
    data object NeedsSetup : ServerKind
    data object Legacy : ServerKind
    /** Correo (o usuario) y PIN, sin lista de perfiles (ya ni en la casa). */
    data object LoginForm : ServerKind
}

/** Cliente del servidor TicoVibes (src/server.js). */
/** La última biblioteca bajada, con su huella (ETag) y de qué servidor y cuenta es. Vive mientras la app esté abierta. */
internal object LibraryCache {
    class Entry(val key: String, val etag: String, val library: Library, val catalogTag: String?)
    @Volatile var last: Entry? = null
}

class Api(serverUrl: String, private val password: String, private val token: String = "") {

    val baseUrl: String = normalize(serverUrl)

    /** El servidor solo revisa la contraseña de Basic auth; el usuario puede ser cualquiera. */
    val authHeader: String? = when {
        token.isNotEmpty() -> "Bearer $token"
        password.isNotEmpty() -> "Basic " + Base64.encodeToString("ticovibes:$password".toByteArray(), Base64.NO_WRAP)
        else -> null
    }

    // ---------- Usuarios ----------

    suspend fun serverKind(): ServerKind {
        val setup = runCatching { JSONObject(request("/api/setup", "GET", auth = false)) }.getOrNull()
        if (setup?.optBoolean("needsSetup") == true) return ServerKind.NeedsSetup
        if (setup?.optBoolean("loginForm") == true || setup?.optBoolean("loginEmail") == true) return ServerKind.LoginForm
        return try {
            val arr = org.json.JSONArray(request("/api/users", "GET", auth = false))
            ServerKind.Profiles((0 until arr.length()).map { UserProfile.fromJson(arr.getJSONObject(it)) })
        } catch (e: NotFoundException) {
            ServerKind.Legacy
        } catch (e: AuthException) {
            ServerKind.Legacy // servidor viejo con contraseña única
        }
    }

    suspend fun login(userId: String, pin: String): Login {
        val body = JSONObject().put("userId", userId).put("pin", pin).put("device", "App Android")
        val o = JSONObject(request("/api/login", "POST", body, auth = false))
        return Login(o.getString("token"), UserProfile.fromJson(o.getJSONObject("user")))
    }

    /** Iniciar sesión con el correo (o el nombre de usuario, si todavía no tiene correo) y el PIN. */
    /** code: el código de dos pasos, solo cuando el servidor lo pidió (al entrar desde fuera de casa). */
    suspend fun loginByName(name: String, password: String, code: String = ""): Login {
        val body = JSONObject().put("email", name).put("pin", password).put("device", "App Android")
        if (code.isNotEmpty()) body.put("code", code)
        val o = JSONObject(request("/api/login", "POST", body, auth = false))
        return Login(o.getString("token"), UserProfile.fromJson(o.getJSONObject("user")))
    }

    // ----- Entrar en una tele con un código (se aprueba desde el celular) -----
    data class TvCode(val code: String, val secret: String, val expiresIn: Int)
    /** La tele pide un código de 6 letras para mostrarlo en grande. */
    suspend fun tvCode(device: String): TvCode {
        val o = JSONObject(request("/api/tele/codigo", "POST", JSONObject().put("device", device), auth = false))
        return TvCode(o.getString("code"), o.getString("secret"), o.optInt("expiresIn", 600))
    }
    /** ¿Ya lo aprobaron? null = todavía no; Login = ya entró; lanza si venció. */
    suspend fun tvCodeStatus(secret: String): Login? {
        val o = JSONObject(request("/api/tele/codigo/estado", "POST", JSONObject().put("secret", secret), auth = false))
        return when (o.optString("status")) {
            "aprobado" -> Login(o.getString("token"), UserProfile.fromJson(o.getJSONObject("user")))
            "esperando" -> null
            else -> throw Exception("El código venció")
        }
    }
    /** Desde el celular: aprobar el código que muestra la tele. Devuelve el nombre de la tele. */
    suspend fun approveTvCode(code: String): String =
        JSONObject(request("/api/tele/aprobar", "POST", JSONObject().put("code", code))).optString("device", "la tele")

    // ----- «Quitar de Continuar viendo» (el minuto se guarda) -----
    suspend fun hideProgress(id: String) { request("/api/progress/$id", "POST", JSONObject().put("hide", true)) }

    // ----- Sagas (colecciones de TMDB) y las películas que faltan -----
    data class SagaMissing(val tmdbId: Int, val title: String, val year: Int?, val image: String?, val requestStatus: String?)
    data class Saga(val id: Int, val name: String, val overview: String?, val poster: String?, val backdrop: String?,
                    val items: List<String>, val total: Int, val missing: List<SagaMissing>)
    suspend fun sagas(): List<Saga> {
        val a = getJson("/api/sagas").optJSONArray("sagas") ?: return emptyList()
        return (0 until a.length()).map { i ->
            val o = a.getJSONObject(i)
            val ids = o.optJSONArray("items")
            val miss = o.optJSONArray("missing")
            Saga(o.getInt("id"), o.optString("name"), o.optStringOrNull("overview"), o.optStringOrNull("poster"), o.optStringOrNull("backdrop"),
                (0 until (ids?.length() ?: 0)).map { ids!!.optString(it) }, o.optInt("total"),
                (0 until (miss?.length() ?: 0)).map { j ->
                    val m = miss!!.getJSONObject(j)
                    SagaMissing(m.optInt("tmdbId"), m.optString("title"), m.optIntOrNull("year"), m.optStringOrNull("image"),
                        m.optJSONObject("request")?.optString("status"))
                })
        }
    }

    /** El usuario propio, con needsEmail / needsPin. */
    suspend fun me(): UserProfile = UserProfile.fromJson(getJson("/api/me"))

    /** Completar la cuenta al entrar: el correo que falta y, si no tiene, un PIN. */
    suspend fun completeAccount(email: String, pin: String): UserProfile =
        UserProfile.fromJson(JSONObject(request("/api/me/completar", "POST", JSONObject().put("email", email).put("pin", pin))))

    // ----- Amigos -----
    suspend fun friends(): Friends = Friends.fromJson(getJson("/api/me/friends"))
    suspend fun addFriend(email: String): Friends = Friends.fromJson(JSONObject(request("/api/me/friends", "POST", JSONObject().put("email", email))))
    suspend fun acceptFriend(requestId: String): Friends = Friends.fromJson(JSONObject(request("/api/me/friends/requests/$requestId/accept", "POST", JSONObject())))
    /** Rechazar una solicitud que llegó o cancelar una que mandé. */
    suspend fun dropFriendRequest(requestId: String): Friends = Friends.fromJson(JSONObject(request("/api/me/friends/requests/$requestId", "DELETE")))
    suspend fun removeFriend(userId: String): Friends = Friends.fromJson(JSONObject(request("/api/me/friends/$userId", "DELETE")))

    /** Foto de perfil. Por internet solo sale con sesión, así que va el token en la dirección. */
    fun avatarUrl(path: String): String {
        val url = absolute(path) ?: path
        if (token.isEmpty()) return url
        return url + (if ('?' in url) "&" else "?") + "token=" + java.net.URLEncoder.encode(token, "UTF-8")
    }

    suspend fun setup(name: String, pin: String): Login {
        val r = JSONObject(request("/api/setup", "POST", JSONObject().put("name", name).put("pin", pin).put("device", "App Android"), auth = false))
        if (r.has("token")) return Login(r.getString("token"), UserProfile.fromJson(r.getJSONObject("user")))
        val users = (serverKind() as? ServerKind.Profiles)?.users.orEmpty()
        val me = users.firstOrNull { it.name == name } ?: users.first()
        return login(me.id, pin)
    }

    suspend fun saveTheme(theme: String) { request("/api/me", "PUT", JSONObject().put("theme", theme)) }

    suspend fun saveVideoPrefs(p: VideoPrefs) { request("/api/me", "PUT", JSONObject().put("video", p.toJson())) }

    // ----- Extras con IA (ideas 9 a 16). Igual que el iPhone (Api.swift / IaServicios.swift). -----
    data class IaFunciones(val resumen: Boolean = false, val asistente: Boolean = false, val locutor: Boolean = false, val locutorActivo: Boolean = false,
                           val caras: Boolean = false, val capitulos: Boolean = false, val fotos: Boolean = false, val fotosIa: Boolean = false)
    data class IaCapitulo(val t: Double, val titulo: String)
    data class IaVideoInfo(val capitulos: List<IaCapitulo>, val resumen: Boolean, val caras: Boolean, val mejorada: Boolean)
    data class IaResumen(val texto: String, val hasta: String?)
    data class IaPersona(val id: String, val nombre: String, val personaje: String?, val foto: String?)
    data class IaCaras(val revisado: Boolean, val personas: List<IaPersona>)
    data class IaMensaje(val role: String, val content: String)
    data class IaAccion(val tipo: String, val ids: List<String>, val id: String?, val clase: String?)
    data class IaFicha(val id: String, val tipo: String, val titulo: String, val sub: String?)
    data class IaChat(val respuesta: String, val acciones: List<IaAccion>, val fichas: List<IaFicha>)
    data class LocutorClip(val listo: Boolean, val url: String?, val texto: String?)
    data class FotosEstado(val hay: Boolean, val fotos: Int, val videos: Int, val ia: Boolean)
    data class Foto(val id: String, val fecha: Long, val tipo: String, val album: String?, val albumNombre: String?, val duracion: Double?) {
        val isVideo get() = tipo == "video"
    }
    data class FotosLista(val fotos: List<Foto>, val mas: Boolean, val modo: String)
    data class FotoAlbum(val id: String, val nombre: String, val n: Int, val portada: String, val hasta: Long)
    data class FotoGrupo(val anio: Int, val hace: Int, val fotos: List<Foto>)
    data class FotoPersona(val id: String, val nombre: String, val n: Int, val portada: String)

    private fun JSONObject.strOrNull(k: String): String? = if (isNull(k)) null else optString(k).takeIf { it.isNotEmpty() }
    private fun <T> JSONArray?.mapObj(f: (JSONObject) -> T): List<T> = if (this == null) emptyList() else (0 until length()).map { f(getJSONObject(it)) }
    private fun foto(o: JSONObject) = Foto(o.getString("id"), o.optLong("fecha"), o.optString("tipo", "foto"), o.strOrNull("album"), o.strOrNull("albumNombre"),
        o.optDouble("duracion").takeIf { !it.isNaN() })
    private fun persona(o: JSONObject) = FotoPersona(o.getString("id"), o.optString("nombre"), o.optInt("n"), o.optString("portada"))

    suspend fun iaFunciones(): IaFunciones = getJson("/api/servicios-ia").let {
        IaFunciones(it.optBoolean("resumen"), it.optBoolean("asistente"), it.optBoolean("locutor"), it.optBoolean("locutorActivo"),
            it.optBoolean("caras"), it.optBoolean("capitulos"), it.optBoolean("fotos"), it.optBoolean("fotosIa"))
    }
    suspend fun iaVideo(id: String): IaVideoInfo = getJson("/api/servicios-ia/video/$id").let { o ->
        IaVideoInfo(o.optJSONArray("capitulos").mapObj { IaCapitulo(it.optDouble("t", 0.0), it.optString("titulo")) },
            o.optBoolean("resumen"), o.optBoolean("caras"), o.optBoolean("mejorada"))
    }
    /** Resumen sin adelantar nada: de un video hasta el segundo [t], o de una serie hasta donde va (t = null). */
    suspend fun iaResumen(id: String, t: Double?): IaResumen {
        val body = JSONObject().put("id", id)
        if (t != null) body.put("t", t.toLong())
        return JSONObject(request("/api/servicios-ia/resumen", "POST", body)).let { IaResumen(it.optString("texto"), it.strOrNull("hasta")) }
    }
    suspend fun iaCaras(id: String, t: Double): IaCaras = getJson("/api/servicios-ia/caras/$id?t=${t.toLong()}").let { o ->
        IaCaras(o.optBoolean("revisado"), o.optJSONArray("personas").mapObj { IaPersona(it.optString("id"), it.optString("nombre"), it.strOrNull("personaje"), it.strOrNull("foto")) })
    }
    suspend fun iaAsistente(mensajes: List<IaMensaje>): IaChat {
        val arr = JSONArray()
        mensajes.takeLast(12).forEach { arr.put(JSONObject().put("role", it.role).put("content", it.content)) }
        val o = JSONObject(request("/api/servicios-ia/asistente", "POST", JSONObject().put("mensajes", arr)))
        return IaChat(o.optString("respuesta", "Listo."),
            o.optJSONArray("acciones").mapObj { a -> IaAccion(a.optString("tipo"), a.optJSONArray("ids")?.let { ids -> (0 until ids.length()).map { ids.getString(it) } } ?: emptyList(), a.strOrNull("id"), a.strOrNull("clase")) },
            o.optJSONArray("fichas").mapObj { f -> IaFicha(f.getString("id"), f.optString("tipo"), f.optString("titulo"), f.strOrNull("sub")) })
    }
    suspend fun setLocutor(on: Boolean): Boolean = JSONObject(request("/api/me/locutor", "PUT", JSONObject().put("on", on))).optBoolean("on")
    suspend fun locutorClips(ids: List<String>, prev: String?): Map<String, LocutorClip> {
        val body = JSONObject().put("ids", JSONArray(ids))
        if (prev != null) body.put("prev", prev)
        val c = JSONObject(request("/api/servicios-ia/locutor", "POST", body)).optJSONObject("clips") ?: return emptyMap()
        return c.keys().asSequence().associateWith { k -> c.getJSONObject(k).let { LocutorClip(it.optBoolean("listo"), it.strOrNull("url"), it.strOrNull("texto")) } }
    }
    suspend fun fotosEstado(): FotosEstado = getJson("/api/fotos/estado").let { FotosEstado(it.optBoolean("hay"), it.optInt("fotos"), it.optInt("videos"), it.optBoolean("ia")) }
    suspend fun fotos(q: String = "", album: String? = null, persona: String? = null, antes: Long? = null): FotosLista {
        val enc = { v: String -> java.net.URLEncoder.encode(v, "UTF-8") }
        val path = buildString {
            append("/api/fotos?limite=150")
            if (q.isNotEmpty()) append("&q=").append(enc(q))
            if (album != null) append("&album=").append(enc(album))
            if (persona != null) append("&persona=").append(enc(persona))
            if (antes != null) append("&antes=").append(antes)
        }
        return getJson(path).let { FotosLista(it.optJSONArray("fotos").mapObj { foto(it) }, it.optBoolean("mas"), it.optString("modo", "fecha")) }
    }
    suspend fun fotoAlbumes(): List<FotoAlbum> = getJson("/api/fotos/albumes").optJSONArray("albumes")
        .mapObj { FotoAlbum(it.getString("id"), it.optString("nombre"), it.optInt("n"), it.optString("portada"), it.optLong("hasta")) }
    suspend fun fotosDia(): List<FotoGrupo> {
        val c = java.util.Calendar.getInstance()
        val fecha = "%02d-%02d".format(c.get(java.util.Calendar.MONTH) + 1, c.get(java.util.Calendar.DAY_OF_MONTH))
        return getJson("/api/fotos/dia?fecha=$fecha").optJSONArray("grupos")
            .mapObj { g -> FotoGrupo(g.optInt("anio"), g.optInt("hace"), g.optJSONArray("fotos").mapObj { foto(it) }) }
    }
    suspend fun fotoPersonas(): List<FotoPersona> = getJson("/api/fotos/personas").optJSONArray("personas").mapObj { persona(it) }
    suspend fun nombrarPersona(id: String, nombre: String): FotoPersona =
        persona(JSONObject(request("/api/fotos/personas/$id", "PUT", JSONObject().put("nombre", nombre))))
    /** Las fotos las carga el sistema de imágenes: llevan ?token= porque no mandan cabeceras. */
    fun fotoUrl(id: String, mini: Boolean = false): String = withToken("$baseUrl/foto/$id" + if (mini) "/mini" else "")

    // ----- Reportar un problema, mis aparatos y correo semanal -----
    data class DeviceSession(val id: String, val device: String, val lastSeen: Long, val current: Boolean)
    data class MeExtras(val hasEmail: Boolean, val boletin: Boolean)
    suspend fun report(itemId: String, kind: String, note: String) {
        request("/api/reportes", "POST", JSONObject().put("itemId", itemId).put("kind", kind).put("note", note))
    }
    suspend fun sessions(): List<DeviceSession> {
        val a = getJson("/api/me/sesiones").optJSONArray("sessions") ?: return emptyList()
        return (0 until a.length()).map { i ->
            val o = a.getJSONObject(i)
            DeviceSession(o.getString("id"), o.optString("device", "Aparato"), o.optLong("lastSeen"), o.optBoolean("current"))
        }
    }
    suspend fun closeSession(id: String) { request("/api/me/sesiones/$id", "DELETE") }
    suspend fun meExtras(): MeExtras = getJson("/api/me").let { MeExtras(!it.isNull("email") && it.optString("email").isNotEmpty(), it.optBoolean("boletin", true)) }
    suspend fun setBoletin(on: Boolean) { request("/api/me/boletin", "PUT", JSONObject().put("on", on)) }

    // ----- Me gusta, recomendaciones y tráileres (Netflix 2/3) -----
    suspend fun ratings(): Map<String, Int> = getJson("/api/me/ratings").let { o -> o.keys().asSequence().associateWith { o.optInt(it) } }
    /** 1 me gusta, 2 me encanta, -1 no es para mí, 0 quitar. */
    suspend fun rate(id: String, value: Int): Map<String, Int> =
        JSONObject(request("/api/me/ratings/$id", "PUT", JSONObject().put("value", value))).let { o -> o.keys().asSequence().associateWith { o.optInt(it) } }
    suspend fun recommendations(): List<cr.ticovibes.app.data.RecRow> {
        val rows = getJson("/api/me/recommendations").optJSONArray("rows") ?: return emptyList()
        return (0 until rows.length()).map { i ->
            val r = rows.getJSONObject(i)
            val t = r.optJSONArray("titles")
            RecRow(r.optString("kind"), r.optString("title"),
                if (t == null) emptyList() else (0 until t.length()).map { j -> t.getJSONObject(j).let { it.optString("type") to it.optString("id") } })
        }
    }
    fun trailerUrl(id: String): String = withToken("$baseUrl/trailer/$id")

    /** Miniaturas al adelantar (null si la PC todavía no las hizo). Se llama fuera del hilo principal. */
    fun trickplayBlocking(id: String): Trickplay? = runCatching {
        val conn = URL("$baseUrl/api/trickplay/$id").openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 6000; conn.readTimeout = 10000
            authHeader?.let { conn.setRequestProperty("Authorization", it) }
            if (conn.responseCode != 200) return@runCatching null
            val o = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            if (!o.optBoolean("ready")) null
            else Trickplay(o.optDouble("interval", 10.0), o.optInt("width"), o.optInt("height"), o.optInt("cols", 10), o.optInt("rows", 10), o.optInt("count"))
        } finally { conn.disconnect() }
    }.getOrNull()

    fun trickplaySheetBlocking(id: String, n: Int): android.graphics.Bitmap? = runCatching {
        val conn = URL("$baseUrl/trickplay/$id/$n.jpg").openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 6000; conn.readTimeout = 15000
            authHeader?.let { conn.setRequestProperty("Authorization", it) }
            if (conn.responseCode != 200) null else conn.inputStream.use { android.graphics.BitmapFactory.decodeStream(it) }
        } finally { conn.disconnect() }
    }.getOrNull()

    /** Sube la foto de perfil (JPEG ya recortado). Devuelve el usuario actualizado. */
    suspend fun uploadAvatar(jpeg: ByteArray): UserProfile = withContext(Dispatchers.IO) {
        val conn = URL("$baseUrl/api/me/avatar").openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "PUT"; conn.doOutput = true
            conn.connectTimeout = 8000; conn.readTimeout = 30000
            authHeader?.let { conn.setRequestProperty("Authorization", it) }
            conn.setRequestProperty("Content-Type", "image/jpeg")
            conn.outputStream.use { it.write(jpeg) }
            val code = conn.responseCode
            if (code !in 200..299) throw Exception("El servidor respondió $code")
            UserProfile.fromJson(JSONObject(conn.inputStream.bufferedReader().use { it.readText() }))
        } finally { conn.disconnect() }
    }

    suspend fun deleteAvatar() { request("/api/me/avatar", "DELETE") }

    suspend fun logout() {
        try { request("/api/logout", "POST") } catch (_: Exception) { /* también se cierra localmente sin conexión */ }
        finally { if (LibraryCache.last?.key == "$baseUrl|$authHeader") LibraryCache.last = null }
    }

    val headers: Map<String, String> get() = authHeader?.let { mapOf("Authorization" to it) } ?: emptyMap()

    /**
     * La biblioteca. El servidor le pone una huella (ETag) a cada respuesta: si es la misma que la app ya tiene,
     * contesta 304 y aquí se devuelve la que ya estaba armada, sin bajarla ni leerla otra vez.
     * (Antes, cada vuelta a la app la bajaba y la armaba completa.)
     */
    suspend fun library(): Library = withContext(Dispatchers.IO) {
        val key = "$baseUrl|$authHeader"
        val had = LibraryCache.last?.takeIf { it.key == key }
        val conn = URL("$baseUrl/api/library" + if (had == null) "?limit=2000" else "").openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "GET"
            conn.connectTimeout = 6000
            conn.readTimeout = 60000
            authHeader?.let { conn.setRequestProperty("Authorization", it) }
            conn.setRequestProperty("Accept", "application/json")
            conn.setRequestProperty("X-Tico-Catalog-Delta", "1")
            had?.let {
                conn.setRequestProperty("If-None-Match", it.etag)
                it.catalogTag?.let { tag -> conn.setRequestProperty("X-Tico-Catalog-Tag", tag) }
            }
            when (val code = conn.responseCode) {
                304 -> had?.library ?: throw Exception("El servidor respondió 304")
                401 -> {
                    if (LibraryCache.last?.key == key) LibraryCache.last = null
                    val err = runCatching { conn.errorStream?.bufferedReader()?.use { it.readText() } }.getOrNull()
                    throw AuthException(err?.contains("needsLogin") == true || token.isNotEmpty())
                }
                404 -> throw NotFoundException()
                in 200..299 -> {
                    var body = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                    var catalogTag = conn.getHeaderField("X-Tico-Catalog-Tag")
                    var etag = conn.getHeaderField("X-Tico-Full-ETag") ?: conn.getHeaderField("ETag")
                    if (body.has("page")) {
                        try {
                            body = collectLibraryPages(body)
                            etag = conn.getHeaderField("X-Tico-Full-ETag")
                        } catch (err: Exception) {
                            if (err is AuthException || err is kotlinx.coroutines.CancellationException) throw err
                            body = getJson("/api/library")
                            require(!body.has("page") && body.optJSONArray("items") != null)
                            // La respuesta de respaldo no tiene la misma huella de la primera página.
                            catalogTag = null
                            etag = null
                        }
                    }
                    val lib = if (body.optBoolean("catalogUnchanged")) {
                        require(had != null && catalogTag != null && catalogTag == had.catalogTag) { "Catálogo incompleto" }
                        val video = body.optJSONObject("me")?.optJSONObject("video")
                        val ffmpeg = body.optBoolean("ffmpeg")
                        if (had.library.ffmpeg == ffmpeg && had.library.meVideo?.toString() == video?.toString()) had.library
                        else had.library.copy(ffmpeg = ffmpeg, meVideo = video)
                    } else if (body.has("catalogDelta")) {
                        try {
                            require(had != null && catalogTag != null && had.catalogTag != null)
                            had.library.applyingDelta(body, had.catalogTag)
                        } catch (err: Exception) {
                            if (LibraryCache.last?.key == key) LibraryCache.last = null
                            throw err
                        }
                    } else {
                        require(body.optJSONArray("items") != null) { "Catálogo incompleto" }
                        Library.fromJson(body)
                    }
                    LibraryCache.last = if (etag.isNullOrBlank()) null else LibraryCache.Entry(key, etag, lib, catalogTag)
                    lib
                }
                else -> {
                    val msg = runCatching { JSONObject(conn.errorStream.bufferedReader().use { it.readText() }).optString("error") }.getOrNull()
                    throw ApiHttpException(code, msg?.takeIf { it.isNotBlank() } ?: "El servidor respondió $code")
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    // Transporte por páginas sin mezclar instantáneas. Solo se instala una biblioteca completa.
    private suspend fun collectLibraryPages(first: JSONObject): JSONObject {
        val expected = first.getJSONObject("page")
        val tag = expected.getString("catalogTag")
        val limit = expected.getInt("limit")
        val total = expected.getInt("totalItems")
        val totalShows = expected.getInt("totalShows")
        require(tag.isNotBlank() && limit in 1..2000 && total in 0..2000000 && totalShows in 0..2000000)
        val items = first.getJSONArray("items")
        val shows = first.getJSONArray("shows")
        var offset = 0
        var showOffset = 0
        var body = first
        while (true) {
            val page = body.getJSONObject("page")
            require(page.getString("catalogTag") == tag && page.getInt("limit") == limit &&
                page.getInt("totalItems") == total && page.getInt("totalShows") == totalShows &&
                page.getInt("offset") == offset && page.getInt("showOffset") == showOffset)
            val rows = body.getJSONArray("items")
            val series = body.getJSONArray("shows")
            require(rows.length() == minOf(limit, total - offset) && series.length() == minOf(limit, totalShows - showOffset))
            if (body !== first) {
                for (i in 0 until rows.length()) items.put(rows.get(i))
                for (i in 0 until series.length()) shows.put(series.get(i))
            }
            offset += rows.length()
            showOffset += series.length()
            require((if (offset == total) page.isNull("nextOffset") else page.getInt("nextOffset") == offset) &&
                (if (showOffset == totalShows) page.isNull("nextShowOffset") else page.getInt("nextShowOffset") == showOffset))
            if (offset == total && showOffset == totalShows) break
            body = getJson("/api/library?limit=$limit&offset=$offset&showOffset=$showOffset&snapshot=" + java.net.URLEncoder.encode(tag, "UTF-8"))
        }
        first.remove("page")
        return first
    }

    // ---------- Bibliotecas (solo administrador): escanear cada una por separado ----------

    data class AdminLibrary(val id: String, val name: String, val type: String, val typeLabel: String, val count: Int, val shows: Int)
    data class AdminLibraries(val libraries: List<AdminLibrary>, val scanning: Boolean, val scanningName: String?)

    suspend fun adminLibraries(): AdminLibraries {
        val o = getJson("/api/libraries")
        val arr = o.optJSONArray("libraries") ?: JSONArray()
        val list = (0 until arr.length()).map { i ->
            val l = arr.getJSONObject(i)
            AdminLibrary(l.getString("id"), l.optString("name"), l.optString("type"), l.optString("typeLabel"), l.optInt("count"), l.optInt("shows"))
        }
        val st = o.optJSONObject("status")
        return AdminLibraries(list, st?.optBoolean("scanning") == true, st?.optStringOrNull("library"))
    }

    /** Empieza a escanear una biblioteca en el servidor y contesta de una vez (no espera a que termine). */
    suspend fun scanLibrary(id: String) { request("/api/libraries/$id/scan?background=1", "POST") }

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

    fun posterUrl(item: MediaItem): String? = item.poster?.let { if (it.startsWith("http") || it.startsWith("file:")) it else baseUrl + it }

    /** Para imágenes que carga el sistema (notificación) sin poder mandar headers. */
    fun withToken(url: String): String =
        if (token.isEmpty()) url else url + (if ('?' in url) "&" else "?") + "token=" + java.net.URLEncoder.encode(token, "UTF-8")

    fun absolute(path: String?): String? = path?.let { if (it.startsWith("http") || it.startsWith("file:")) it else baseUrl + it }

    /** Póster de una serie (el servidor usa el del primer episodio si no hay). */
    fun showPosterUrl(showId: String): String = "$baseUrl/art/$showId"

    /** Subtítulo convertido a WebVTT por el servidor. */
    fun subtitleUrl(itemId: String, index: Int): String = "$baseUrl/api/subs/$itemId/$index"

    /**
     * Subtítulo con el ajuste de la persona: [offsetSec] = segundo en que empezó un video convertido a mitad,
     * [delaySec] = retraso elegido (+ = salen después). El servidor quita los sonidos si eligió «solo diálogos».
     */
    fun subtitleUrl(itemId: String, index: Int, offsetSec: Long, delaySec: Double): String {
        val qs = listOfNotNull(offsetSec.takeIf { it > 0 }?.let { "offset=$it" }, delaySec.takeIf { it != 0.0 }?.let { "retraso=$it" })
        return subtitleUrl(itemId, index) + if (qs.isEmpty()) "" else "?" + qs.joinToString("&")
    }

    /** Progreso guardado en el servidor: id -> (segundos, duración, terminado, cuándo). */
    suspend fun progress(): Map<String, ServerProgress> {
        val o = getJson("/api/progress")
        return o.keys().asSequence().associateWith { id ->
            val p = o.getJSONObject(id)
            ServerProgress(p.optDouble("t", 0.0).toLong(), p.optDouble("duration", 0.0).toLong(),
                p.optBoolean("finished"), p.optLong("updatedAt"), p.optBoolean("hidden"))
        }
    }

    /** Guarda el minuto en el servidor para seguir en otro dispositivo. Bloquea: llamar fuera del hilo principal. */
    /** ¿El servidor se va a actualizar? true = sí (pausar el video), false = todo bien, null = no contesta. */
    fun maintenanceBlocking(): Boolean? = runCatching<Boolean?> {
        val conn = URL("$baseUrl/api/ping").openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 4000
            conn.readTimeout = 4000
            conn.useCaches = false
            if (conn.responseCode !in 200..299) null
            else JSONObject(conn.inputStream.bufferedReader().use { it.readText() }).optBoolean("maintenance")
        } finally {
            conn.disconnect()
        }
    }.getOrNull()

    /** paused: si se acaba de pausar (true) o de seguir (false), para las señales de la casa inteligente. */
    fun saveProgressBlocking(id: String, seconds: Long, durationSec: Long, updatedAt: Long? = null, paused: Boolean? = null): Boolean =
        runCatching {
            val conn = URL("$baseUrl/api/progress/$id").openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "POST"
                conn.connectTimeout = 5000
                conn.readTimeout = 5000
                conn.doOutput = true
                authHeader?.let { conn.setRequestProperty("Authorization", it) }
                conn.setRequestProperty("Content-Type", "application/json")
                val body = JSONObject().put("t", seconds).put("duration", durationSec)
                updatedAt?.let { body.put("updatedAt", it) }
                paused?.let { body.put("paused", it) }
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
                conn.responseCode in 200..299
            } finally {
                conn.disconnect()
            }
        }.getOrDefault(false)

    // ---------- Radio en vivo ----------

    /** Emisoras que el administrador agregó. La señal pasa por el servidor (/radio/:id). */
    suspend fun radio(): List<Station> = stations(getJson("/api/radio").optJSONArray("stations"))

    private fun stations(arr: JSONArray?): List<Station> {
        if (arr == null) return emptyList()
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            val tags = o.optJSONArray("tags")
            Station(o.getString("id"), o.optString("name"), (0 until (tags?.length() ?: 0)).map { tags!!.getString(it) },
                absolute(o.optStringOrNull("logo")), baseUrl + o.optString("stream", "/radio/" + o.getString("id")), o.optBoolean("video"))
        }
    }

    /** ¿La emisora está transmitiendo video ahora? embed = reproductor de YouTube para incrustar. */
    data class RadioVideo(val live: Boolean, val embed: String?, val reason: String?)
    suspend fun radioVideo(id: String): RadioVideo = getJson("/api/radio/$id/video").let {
        RadioVideo(it.optBoolean("live"), it.optStringOrNull("embed"), it.optStringOrNull("reason"))
    }

    /** TV en vivo de Costa Rica: canales con su señal oficial (página del canal o YouTube). */
    data class TvChannel(val id: String, val name: String, val number: String?, val region: String?, val note: String?,
                         val logo: String?, val always: Boolean, val homepage: String?,
                         /** Guía (XMLTV): lo que pasa ahora y lo que sigue; null si el server no tiene guía. */
                         val now: Program? = null, val next: Program? = null,
                         /** El administrador dejó grabar este canal (solo los de señal propia). */
                         val grabable: Boolean = false) {
        val subtitle get() = note ?: if (always) (region?.takeIf { it != "Nacional" } ?: "Las 24 horas") else "Cuando transmite en YouTube"
        val label get() = if (number != null) "$name · $number" else name
    }
    suspend fun tvChannels(): List<TvChannel> {
        val arr = getJson("/api/tv").optJSONArray("channels") ?: return emptyList()
        return (0 until arr.length()).map { i -> arr.getJSONObject(i).let { o ->
            TvChannel(o.getString("id"), o.optString("name"), o.optStringOrNull("number"), o.optStringOrNull("region"), o.optStringOrNull("note"),
                absolute(o.optStringOrNull("logo")), o.optBoolean("always"), o.optStringOrNull("homepage"),
                Program.from(o.optJSONObject("now")), Program.from(o.optJSONObject("next")), o.optBoolean("grabable"))
        } }
    }
    /** Qué se puede ver ahora: type "hls" (url = señal del canal) o "youtube" (embed); si no, reason. */
    data class TvLive(val live: Boolean, val type: String?, val url: String?, val embed: String?, val reason: String?, val homepage: String?)
    suspend fun tvLive(id: String): TvLive = getJson("/api/tv/$id/live").let {
        TvLive(it.optBoolean("live"), it.optStringOrNull("type"), it.optStringOrNull("url"), it.optStringOrNull("embed"),
            it.optStringOrNull("reason"), it.optStringOrNull("homepage"))
    }

    data class Country(val code: String, val name: String)
    data class MyRadio(val favorites: List<Station>, val recent: List<Station>)
    private fun myRadio(j: JSONObject) = MyRadio(stations(j.optJSONArray("favorites")), stations(j.optJSONArray("recent")))

    /** Favoritas y escuchadas recientemente de este usuario. */
    suspend fun myRadio(): MyRadio = myRadio(getJson("/api/me/radio"))
    suspend fun favoriteStation(id: String, on: Boolean): MyRadio =
        myRadio(JSONObject(request("/api/me/radio/favorite", "POST", JSONObject().put("id", id).put("on", on))))
    suspend fun stationPlayed(id: String) { runCatching { request("/api/me/radio/played", "POST", JSONObject().put("id", id)) } }
    suspend fun radioCountries(): List<Country> {
        val arr = getJson("/api/radio/countries").optJSONArray("countries") ?: return emptyList()
        return (0 until arr.length()).map { arr.getJSONObject(it).let { o -> Country(o.optString("code"), o.optString("name")) } }
    }
    suspend fun radioCountry(code: String): List<Station> = stations(getJson("/api/radio/country/$code").optJSONArray("stations"))
    suspend fun radioFeatured(): List<Station> = stations(getJson("/api/radio/featured").optJSONArray("stations"))
    suspend fun radioFind(q: String): List<Station> =
        stations(getJson("/api/radio/find?q=" + java.net.URLEncoder.encode(q, "UTF-8")).optJSONArray("stations"))

    // ---------- Mi biblioteca de música y Explorar ----------

    private fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { optString(it) }

    /** Canciones que este usuario agregó a su biblioteca. */
    suspend fun myMusic(): Set<String> = getJson("/api/me/music").optJSONArray("songs").strings().toSet()
    suspend fun changeMyMusic(add: List<String> = emptyList(), remove: List<String> = emptyList()): Set<String> =
        JSONObject(request("/api/me/music", "POST", JSONObject().put("add", JSONArray(add)).put("remove", JSONArray(remove))))
            .optJSONArray("songs").strings().toSet()

    // ----- Playlists de cada usuario -----
    suspend fun playlists(): List<Playlist> = allPlaylists().first
    /** Las propias y las que otras personas comparten con la casa (en esas todos pueden agregar). */
    suspend fun allPlaylists(): Pair<List<Playlist>, List<Playlist>> {
        val j = getJson("/api/me/playlists")
        fun list(k: String) = j.optJSONArray(k).let { a -> (0 until (a?.length() ?: 0)).map { Playlist.fromJson(a!!.getJSONObject(it)) } }
        return list("playlists") to list("shared")
    }
    suspend fun createPlaylist(name: String, songs: List<String> = emptyList()): Playlist =
        Playlist.fromJson(JSONObject(request("/api/me/playlists", "POST", JSONObject().put("name", name).put("songs", JSONArray(songs)))))
    /** name: nombre nuevo. add: al final. remove: quitar. order: el orden completo nuevo. */
    suspend fun changePlaylist(id: String, name: String? = null, add: List<String> = emptyList(), remove: List<String> = emptyList(),
                               order: List<String>? = null, shared: Boolean? = null): Playlist {
        val body = JSONObject().put("add", JSONArray(add)).put("remove", JSONArray(remove))
        if (name != null) body.put("name", name)
        if (shared != null) body.put("shared", shared)
        if (order != null) body.put("songs", JSONArray(order))
        return Playlist.fromJson(JSONObject(request("/api/me/playlists/$id", "PUT", body)))
    }
    suspend fun deletePlaylist(id: String) { request("/api/me/playlists/$id", "DELETE") }

    // ----- Podcasts y audiolibros -----
    suspend fun audiobooks(): List<AudioBook> =
        getJson("/api/audiolibros").optJSONArray("books").let { a -> (0 until (a?.length() ?: 0)).map { AudioBook.fromJson(a!!.getJSONObject(it)) } }
    suspend fun myPodcasts(): List<PodcastFeed> =
        getJson("/api/me/podcasts").optJSONArray("podcasts").let { a -> (0 until (a?.length() ?: 0)).map { PodcastFeed.fromJson(a!!.getJSONObject(it)) } }
    suspend fun podcast(id: String): PodcastFeed = PodcastFeed.fromJson(getJson("/api/podcasts/$id"))
    suspend fun searchPodcasts(q: String): List<PodcastResult> =
        getJson("/api/podcasts/buscar?q=" + java.net.URLEncoder.encode(q, "UTF-8")).optJSONArray("results").let { a ->
            (0 until (a?.length() ?: 0)).map { a!!.getJSONObject(it).let { o -> PodcastResult(o.optString("feedUrl"), o.optString("title"), o.optStringOrNull("author"), o.optStringOrNull("image")) } }
        }
    suspend fun subscribePodcast(feedUrl: String): PodcastFeed =
        PodcastFeed.fromJson(JSONObject(request("/api/me/podcasts", "POST", JSONObject().put("feedUrl", feedUrl))))
    suspend fun unsubscribePodcast(id: String) { request("/api/me/podcasts/$id", "DELETE") }
    /** Dónde quedó cada episodio/libro (clave -> progreso) y la velocidad elegida. */
    suspend fun listenState(): Pair<Map<String, ListenProgress>, Float> {
        val o = getJson("/api/me/escuchar")
        val p = o.optJSONObject("progress")
        val map = p?.keys()?.asSequence()?.associateWith { k -> p.getJSONObject(k).let {
            ListenProgress(it.optDouble("pos", 0.0), it.optDouble("dur").takeIf { d -> !d.isNaN() }, it.optBoolean("done"), if (it.has("track")) it.optInt("track") else null)
        } } ?: emptyMap()
        return map to o.optDouble("speed", 1.0).toFloat()
    }
    suspend fun saveListen(body: JSONObject) { request("/api/me/escuchar", "PUT", body) }

    /** Resultado de importar una playlist de otro servicio. */
    data class ImportResult(val playlist: Playlist, val service: String?, val total: Int, val found: Int, val missing: Int, val requested: Int)
    /**
     * Importa una playlist de Spotify, Apple Music, YouTube Music, Amazon Music, TIDAL, Deezer, SoundCloud, Pandora,
     * Qobuz o Audiomack (url) o una lista pegada (text). El servidor la arma con lo que hay y pide lo que falta.
     */
    suspend fun importPlaylist(url: String, text: String, name: String, pedir: Boolean): ImportResult {
        val o = JSONObject(request("/api/me/playlists/import", "POST",
            JSONObject().put("url", url).put("text", text).put("name", name).put("pedir", pedir)))
        return ImportResult(Playlist.fromJson(o.getJSONObject("playlist")), o.optStringOrNull("service"),
            o.optInt("total"), o.optInt("found"), o.optInt("missing"), o.optInt("requested"))
    }

    /** Cuenta lo que escucha cada uno (para "Lo más escuchado" en Explorar). */
    suspend fun played(id: String) { runCatching { request("/api/played/$id", "POST") } }

    /** Autoplay: canciones parecidas a las últimas que sonaron (`seeds`, la más reciente primero). */
    /** [dj]: modo DJ: el servidor las ordena por tono y tempo compatibles (rueda Camelot). */
    suspend fun autoplay(seeds: List<String>, exclude: List<String>, dj: Boolean = false): List<String> =
        getJson("/api/me/autoplay?seed=${seeds.take(5).joinToString(",")}&exclude=${exclude.takeLast(300).joinToString(",")}" + if (dj) "&dj=1" else "")
            .optJSONArray("songs").strings()

    // ---------- Mis aparatos (como Spotify Connect) y grupos de varios cuartos ----------

    data class DeviceState(val id: String?, val title: String, val artist: String, val position: Double, val duration: Double,
                           val playing: Boolean, val volume: Double?, val queue: List<String>, val index: Int, val group: String?)
    data class Aparato(val id: String, val name: String, val kind: String, val me: Boolean, val live: Boolean, val delayMs: Int, val state: DeviceState?)
    data class GroupMember(val id: String, val name: String, val online: Boolean, val delayMs: Int)
    data class Grupo(val id: String, val name: String, val version: Int, val queue: List<String>, val index: Int, val current: String?,
                     val playing: Boolean, val anchorPos: Double, val anchorAt: Double, val members: List<GroupMember>)

    fun grupo(o: JSONObject): Grupo {
        val a = o.optJSONObject("anchor")
        val m = o.optJSONArray("members") ?: JSONArray()
        return Grupo(o.optString("id"), o.optString("name"), o.optInt("version"), o.optJSONArray("queue").strings(), o.optInt("index"),
            o.str("current"), o.optBoolean("playing"), a?.optDouble("pos", 0.0) ?: 0.0, a?.optDouble("at", 0.0) ?: 0.0,
            (0 until m.length()).map { i -> m.getJSONObject(i).let { x -> GroupMember(x.optString("id"), x.optString("name"), x.optBoolean("online"), x.optInt("delayMs")) } })
    }
    data class AparatosList(val devices: List<Aparato>, val groups: List<Grupo>)

    private fun aparato(o: JSONObject): Aparato {
        val s = o.optJSONObject("state")
        val st = s?.let {
            DeviceState(it.str("id"), it.optString("title"), it.optString("artist"), it.optDouble("position", 0.0), it.optDouble("duration", 0.0),
                it.optBoolean("playing"), if (it.isNull("volume")) null else it.optDouble("volume"), it.optJSONArray("queue").strings(), it.optInt("index"), it.str("group"))
        }
        return Aparato(o.optString("id"), o.optString("name"), o.optString("kind"), o.optBoolean("me"), o.optBoolean("live"), o.optInt("delayMs"), st)
    }

    suspend fun aparatos(me: String): AparatosList {
        val o = getJson("/api/aparatos?yo=$me")
        val d = o.optJSONArray("devices") ?: JSONArray()
        val g = o.optJSONArray("groups") ?: JSONArray()
        return AparatosList((0 until d.length()).map { aparato(d.getJSONObject(it)) }, (0 until g.length()).map { grupo(g.getJSONObject(it)) })
    }
    /** Reporte de este aparato; contesta {orders, delayMs}. */
    suspend fun reportDevice(body: JSONObject): JSONObject = JSONObject(request("/api/aparatos/estado", "POST", body))
    suspend fun deviceCommand(id: String, body: JSONObject) { request("/api/aparatos/$id/orden", "POST", body) }
    suspend fun transfer(from: String, to: String) { request("/api/aparatos/pasar", "POST", JSONObject().put("from", from).put("to", to)) }
    suspend fun setDelay(id: String, ms: Int) { request("/api/aparatos/$id/retraso", "PUT", JSONObject().put("ms", ms)) }
    suspend fun createGroup(name: String, members: List<String>): Grupo =
        grupo(JSONObject(request("/api/grupos", "POST", JSONObject().put("name", name).put("members", JSONArray(members)))))
    suspend fun deleteGroup(id: String) { request("/api/grupos/$id", "DELETE") }
    suspend fun groupCommand(id: String, body: JSONObject): Grupo = grupo(JSONObject(request("/api/grupos/$id/orden", "POST", body)))

    /** Diferencia con el reloj del server (ms) y la ida y vuelta (ms), para el reloj común de los grupos. */
    suspend fun serverClock(): Pair<Double, Double>? = runCatching {
        val t0 = System.currentTimeMillis().toDouble()
        val t = getJson("/api/hora").getDouble("t")
        val t1 = System.currentTimeMillis().toDouble()
        (t - (t0 + t1) / 2) to (t1 - t0)
    }.getOrNull()

    /** Conexión en vivo para recibir órdenes (la misma de Siri y Alexa), con el id de este aparato. */
    fun eventsUrl(aparato: String, name: String, kind: String, voiceName: String?): String = buildString {
        append("$baseUrl/api/remote/events?aparato=").append(java.net.URLEncoder.encode(aparato, "UTF-8"))
        append("&nombre=").append(java.net.URLEncoder.encode(name, "UTF-8"))
        append("&tipo=").append(kind)
        if (!voiceName.isNullOrBlank()) append("&device=").append(java.net.URLEncoder.encode(voiceName, "UTF-8"))
    }

    // ---------- Adivina la canción ----------

    data class AdivinaAnswer(val choice: Int, val points: Int, val ok: Boolean)
    data class AdivinaPlayer(val userId: String, val name: String, val score: Int, val answered: Boolean, val last: AdivinaAnswer?)
    data class Adivina(val code: String, val mode: String, val isHost: Boolean, val version: Int, val ended: Boolean, val phase: String,
                       val round: Int, val rounds: Int, val leftMs: Long, val options: List<String>, val correct: Int?, val song: String?,
                       val clip: String?, val mine: AdivinaAnswer?, val joined: Boolean, val players: List<AdivinaPlayer>)

    private fun advAnswer(o: JSONObject?) = o?.let { AdivinaAnswer(it.optInt("choice"), it.optInt("points"), it.optBoolean("ok")) }
    private fun adivina(o: JSONObject): Adivina {
        val ps = o.optJSONArray("players") ?: JSONArray()
        return Adivina(o.optString("code"), o.optString("mode"), o.optBoolean("isHost"), o.optInt("version"), o.optBoolean("ended"),
            o.optString("phase"), o.optInt("round", -1), o.optInt("rounds"), o.optLong("leftMs"), o.optJSONArray("options").strings(),
            if (o.isNull("correct") || !o.has("correct")) null else o.optInt("correct"), o.str("song"), o.str("clip"),
            advAnswer(o.optJSONObject("mine")), o.optBoolean("joined"),
            (0 until ps.length()).map { i -> ps.getJSONObject(i).let { p -> AdivinaPlayer(p.optString("userId"), p.optString("name"), p.optInt("score"), p.optBoolean("answered"), advAnswer(p.optJSONObject("last"))) } })
    }
    suspend fun adivinaCreate(mode: String, rounds: Int, from: String, plays: Boolean): Adivina =
        adivina(JSONObject(request("/api/adivina", "POST", JSONObject().put("modo", mode).put("rondas", rounds).put("de", from).put("juega", plays))))
    /** Con [version]: espera hasta 25 s a que cambie algo. */
    suspend fun adivina(code: String, version: Int? = null): Adivina = adivina(getJson("/api/adivina/$code" + (version?.let { "?v=$it" } ?: "")))
    suspend fun adivinaAction(code: String, action: String, body: JSONObject = JSONObject()): Adivina =
        adivina(JSONObject(request("/api/adivina/$code/$action", "POST", body)))
    suspend fun adivinaLeave(code: String) { runCatching { request("/api/adivina/$code/salir", "POST", JSONObject()) } }
    fun adivinaClipUrl(path: String) = withToken(baseUrl + path)

    // ---------- Last.fm y ListenBrainz ----------

    data class ScrobbleStatus(val lastfmAvailable: Boolean, val lastfmConnected: Boolean, val lastfmName: String?, val lastfmWaiting: Boolean,
                              val lbConnected: Boolean, val lbName: String?, val sent: Int)
    private fun scrobble(o: JSONObject): ScrobbleStatus {
        val l = o.optJSONObject("lastfm") ?: JSONObject()
        val b = o.optJSONObject("listenbrainz") ?: JSONObject()
        return ScrobbleStatus(l.optBoolean("available"), l.optBoolean("connected"), l.str("name"), l.optBoolean("waiting"),
            b.optBoolean("connected"), b.str("name"), o.optInt("sent"))
    }
    suspend fun scrobble(): ScrobbleStatus = scrobble(getJson("/api/me/scrobble"))
    suspend fun lastfmConnect(): String = JSONObject(request("/api/me/scrobble/lastfm/conectar", "POST", JSONObject())).getString("url")
    suspend fun lastfmDone(): ScrobbleStatus = scrobble(JSONObject(request("/api/me/scrobble/lastfm/listo", "POST", JSONObject())))
    suspend fun listenbrainzSet(token: String): ScrobbleStatus = scrobble(JSONObject(request("/api/me/scrobble/listenbrainz", "PUT", JSONObject().put("token", token))))
    suspend fun scrobbleDisconnect(service: String): ScrobbleStatus = scrobble(JSONObject(request("/api/me/scrobble/$service", "DELETE")))

    /** Mezclas «Para ti» que arma el servidor (Mezcla diaria, Descubrimiento semanal, En repetición…). */
    data class Mix(val id: String, val kind: String?, val name: String, val subtitle: String?, val songs: List<String>, val cover: List<String>)
    suspend fun mixes(): List<Mix> {
        val a = getJson("/api/me/mixes").optJSONArray("mixes")
        return (0 until (a?.length() ?: 0)).map { i -> a!!.getJSONObject(i).let { o ->
            Mix(o.optString("id"), o.optString("kind").ifEmpty { null }, o.optString("name"), o.optString("subtitle").ifEmpty { null },
                o.optJSONArray("songs").strings(), o.optJSONArray("cover").strings()) } }
    }

    // ----- Escuchar juntos (como Jam de Spotify) -----
    data class JamMember(val userId: String, val name: String)
    data class JamState(
        val code: String, val hostId: String?, val hostName: String?, val version: Int, val ended: Boolean,
        val members: List<JamMember>, val queue: List<String>, val index: Int, val current: String?,
        val position: Double, val playing: Boolean,
        /** "music" (Escuchar juntos) o "video" (Ver juntos). */
        val kind: String = "music",
        /** Quién hizo el último cambio. */
        val by: String? = null,
        /** Hora del server (ms) en que la sesión iba por [position]. */
        val serverTime: Double = 0.0,
    ) {
        val isVideo: Boolean get() = kind == "video"

        companion object {
            fun fromJson(o: JSONObject): JamState {
                val m = o.optJSONArray("members")
                val q = o.optJSONArray("queue")
                return JamState(o.optString("code"), o.optString("hostId").ifEmpty { null }, o.optString("hostName").ifEmpty { null },
                    o.optInt("version", -1), o.optBoolean("ended"),
                    (0 until (m?.length() ?: 0)).map { i -> m!!.getJSONObject(i).let { JamMember(it.optString("userId"), it.optString("name")) } },
                    (0 until (q?.length() ?: 0)).map { q!!.optString(it) }, o.optInt("index"),
                    if (o.isNull("current")) null else o.optString("current").ifEmpty { null },
                    o.optDouble("position", 0.0).let { if (it.isNaN()) 0.0 else it }, o.optBoolean("playing"),
                    o.optString("kind").ifEmpty { "music" }, o.optString("by").ifEmpty { null },
                    o.optDouble("serverTime", 0.0))
            }
        }
    }
    private fun jamBody(queue: List<String>, index: Int, position: Double, playing: Boolean) =
        JSONObject().put("queue", JSONArray(queue)).put("index", index).put("position", position).put("playing", playing)
    /** La sesión en la que ya está esta persona (si hay) y las abiertas en la casa. */
    suspend fun jams(): Pair<JamState?, List<JamState>> {
        val j = getJson("/api/jam")
        val mine = j.optJSONObject("mine")?.let { JamState.fromJson(it) }
        val a = j.optJSONArray("open")
        return mine to (0 until (a?.length() ?: 0)).map { JamState.fromJson(a!!.getJSONObject(it)) }
    }
    suspend fun jamStart(queue: List<String>, index: Int, position: Double, playing: Boolean, kind: String = "music", at: Double? = null) =
        JamState.fromJson(JSONObject(request("/api/jam", "POST", jamBody(queue, index, position, playing).put("kind", kind).putOpt("at", at))))
    suspend fun jamJoin(code: String) = JamState.fromJson(JSONObject(request("/api/jam/$code/join", "POST", JSONObject())))
    /** all: «Terminar para todos» (solo cuenta si la empezó esta persona; si no, la sesión sigue para los demás). */
    suspend fun jamLeave(code: String, all: Boolean = false) { runCatching { request("/api/jam/$code/leave", "POST", JSONObject().put("all", all)) } }
    suspend fun jamUpdate(code: String, queue: List<String>, index: Int, position: Double, playing: Boolean) =
        JamState.fromJson(JSONObject(request("/api/jam/$code/state", "POST", jamBody(queue, index, position, playing))))
    /** Escuchar juntos: solo lo que cambió. [at] = hora del server en que la canción iba por [position] (así no importa cuánto tarde en llegar). */
    suspend fun jamMusic(code: String, queue: List<String>?, index: Int?, position: Double, playing: Boolean, at: Double?) =
        JamState.fromJson(JSONObject(request("/api/jam/$code/state", "POST", JSONObject().put("position", position).put("playing", playing)
            .putOpt("queue", queue?.let { JSONArray(it) }).putOpt("index", index).putOpt("at", at))))
    suspend fun jamAdd(code: String, ids: List<String>) =
        JamState.fromJson(JSONObject(request("/api/jam/$code/add", "POST", JSONObject().put("ids", JSONArray(ids)))))
    /** Espera hasta 25 s a que cambie algo en la sesión (el servidor contesta apenas alguien hace algo). */
    suspend fun jamWait(code: String, version: Int) = JamState.fromJson(getJson("/api/jam/$code?v=$version"))
    /** Cómo va la sesión ahora mismo (sin esperar cambios). */
    suspend fun jamNow(code: String) = JamState.fromJson(getJson("/api/jam/$code"))
    /** Le cuenta al servidor algo que este aparato hizo solo en Ver juntos (sale en el registro de Ver juntos). */
    suspend fun jamNote(code: String, text: String) { runCatching { request("/api/jam/$code/note", "POST", JSONObject().put("text", text)) } }

    /** Tu año en TicoVibes: resumen anual de lo que escuchó este usuario (el JSON tal cual del servidor). */
    suspend fun resumen(year: Int? = null): JSONObject = getJson(if (year == null) "/api/me/resumen" else "/api/me/resumen?year=$year")

    data class Watching(val name: String, val id: String)
    data class Family(val name: String, val songs: List<String>)
    data class Explore(
        val newest: List<String>, val topMusic: List<String>, val topVideo: List<String>,
        val watching: List<Watching>, val family: List<Family>, val genres: List<String>,
        /** Sorpréndeme: canciones que no están en su biblioteca, parecidas a lo que escucha. */
        val surprise: List<String> = emptyList(),
        /** Top 100 de Apple Music y Spotify (el server las revisa cada mañana). */
        val charts: List<ChartSummary> = emptyList(),
    )
    data class ChartSummary(val id: String, val source: String, val title: String, val genre: String?, val count: Int, val inLibrary: Int, val cover: String?)
    /** Canción de un Top 100: id es la canción de la biblioteca (null si no está). */
    data class ChartSong(val rank: Int, val title: String, val artist: String, val art: String?, val id: String?, val requested: Boolean)
    data class ChartList(val id: String, val source: String, val title: String, val genre: String?, val updatedAt: Long, val songs: List<ChartSong>)

    private fun org.json.JSONObject.str(k: String): String? = if (isNull(k)) null else optString(k).ifEmpty { null }
    suspend fun chart(id: String): ChartList {
        val j = getJson("/api/charts/" + java.net.URLEncoder.encode(id, "UTF-8"))
        val a = j.optJSONArray("songs")
        return ChartList(j.optString("id"), j.optString("source"), j.optString("title"), j.str("genre"), j.optLong("updatedAt"),
            (0 until (a?.length() ?: 0)).map { i -> a!!.getJSONObject(i).let { o ->
                ChartSong(o.optInt("rank"), o.optString("title"), o.optString("artist"), o.str("art"), o.str("id"), o.optBoolean("requested")) } })
    }
    suspend fun explore(): Explore {
        val j = getJson("/api/explore")
        val w = j.optJSONArray("watching")
        val f = j.optJSONArray("family")
        return Explore(
            j.optJSONArray("newest").strings(), j.optJSONArray("topMusic").strings(), j.optJSONArray("topVideo").strings(),
            (0 until (w?.length() ?: 0)).map { w!!.getJSONObject(it).let { o -> Watching(o.optString("name"), o.optString("id")) } },
            (0 until (f?.length() ?: 0)).map { f!!.getJSONObject(it).let { o -> Family(o.optString("name"), o.optJSONArray("songs").strings()) } },
            j.optJSONArray("genres").strings(),
            j.optJSONArray("surprise").strings(),
            j.optJSONArray("charts").let { c -> (0 until (c?.length() ?: 0)).map { i -> c!!.getJSONObject(i).let { o ->
                ChartSummary(o.optString("id"), o.optString("source"), o.optString("title"), o.str("genre"), o.optInt("count"), o.optInt("inLibrary"), o.str("cover")) } } },
        )
    }

    // ---------- Letras (karaoke) ----------

    /** Una línea de la letra: t = cuándo empieza (ms); words = tiempo de cada palabra si el .lrc lo trae. */
    data class LyricLine(val t: Long, val text: String, val words: List<Pair<Long, String>>? = null)
    /** wordsFrom: de dónde salen los tiempos de cada palabra: archivo (.lrc mejorado), whisper o estimado (por el servidor). */
    data class Lyrics(val synced: List<LyricLine>, val plain: String?, val source: String?, val wordsFrom: String? = null)

    /** Letra de una canción: el .lrc de su carpeta o LRCLIB (lo busca el servidor). null = no tiene. */
    suspend fun lyrics(id: String): Lyrics? {
        val j = getJson("/api/lyrics/$id")
        if (!j.optBoolean("found")) return null
        val a = j.optJSONArray("synced")
        val lines = (0 until (a?.length() ?: 0)).map { i ->
            val o = a!!.getJSONObject(i)
            val w = o.optJSONArray("words")
            LyricLine(o.optLong("t"), o.optString("text"),
                w?.let { (0 until it.length()).map { k -> it.getJSONObject(k).let { x -> x.optLong("t") to x.optString("w") } } })
        }
        return Lyrics(lines, j.str("plain"), j.str("source"), j.str("wordsFrom"))
    }

    // ---------- Karaoke (bajar la voz, como Apple Music Sing) ----------

    /**
     * El servidor separa la voz de la música con Demucs, una vez por canción.
     * state: none (nunca), queued (en fila), working (separando), ready, error.
     */
    data class KaraokeStatus(val available: Boolean, val state: String, val progress: Double?, val etaSec: Double?,
                             val position: Int?, val waiting: Boolean, val error: String?) {
        companion object {
            fun from(j: JSONObject) = KaraokeStatus(j.optBoolean("available"), j.optString("state", "none"),
                j.optDouble("progress").takeIf { !it.isNaN() }, j.optDouble("etaSec").takeIf { !it.isNaN() },
                j.optInt("position").takeIf { j.has("position") }, j.optBoolean("waiting"),
                if (j.isNull("error")) null else j.optString("error").ifEmpty { null })
        }
    }

    suspend fun karaokeStatus(id: String) = KaraokeStatus.from(getJson("/api/karaoke/$id"))

    /** Pide separar la voz ya (si falta). Si el servidor no tiene el karaoke instalado, falla con KaraokeMissing. */
    suspend fun karaokeRequest(id: String): KaraokeStatus = try {
        KaraokeStatus.from(JSONObject(request("/api/karaoke/$id", "POST", JSONObject())))
    } catch (e: Exception) {
        if (e.message?.contains("no está instalado") == true) throw KaraokeMissing() else throw e
    }
    class KaraokeMissing : Exception("El karaoke no está instalado en el server")

    /** part: "instrumental" (todo menos la voz) o "voz". Mismo largo exacto que la canción. */
    fun karaokeUrl(id: String, part: String) = "$baseUrl/karaoke/$id/$part.m4a"

    // ---------- Pedidos de música ----------

    data class MusicRequest(
        val id: String, val userName: String, val kind: String, val artist: String, val title: String,
        val note: String?, val status: String, val adminNote: String?, val createdAt: Long,
        val year: String? = null, val image: String? = null,
    )

    /** Resultado de Identificar: una canción, película o serie encontrada en internet. */
    data class IdentifyResult(
        val type: String, val title: String, val artist: String?, val album: String?, val year: String?,
        val original: String?, val overview: String?, val image: String?, val extId: String?, val have: Boolean,
    )

    /** Busca en internet (MusicBrainz para canciones, TMDB para películas y series) para pedir con el nombre exacto. */
    suspend fun identify(type: String, query: String): List<IdentifyResult> {
        val q = java.net.URLEncoder.encode(query, "UTF-8")
        val arr = JSONObject(request("/api/identify?type=$type&q=$q", "GET")).optJSONArray("results") ?: return emptyList()
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            IdentifyResult(o.optString("type"), o.optString("title"), o.optStringOrNull("artist"), o.optStringOrNull("album"),
                o.optStringOrNull("year"), o.optStringOrNull("original"), o.optStringOrNull("overview"), o.optStringOrNull("image"),
                o.optStringOrNull("extId"), o.optBoolean("have"))
        }
    }

    suspend fun requests(): List<MusicRequest> {
        val arr = org.json.JSONArray(request("/api/requests", "GET"))
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            MusicRequest(o.optString("id"), o.optString("userName"), o.optString("kind"), o.optStringOrNull("artist").orEmpty(), o.optStringOrNull("title").orEmpty(),
                o.optStringOrNull("note"), o.optString("status", "pendiente"), o.optStringOrNull("adminNote"), o.optLong("createdAt"),
                o.optStringOrNull("year"), o.optStringOrNull("image"))
        }.sortedByDescending { it.createdAt }
    }

    /** Qué sabe hacer el server con audio: diálogos (Whisper) y permiso de Shazam para Android. */
    data class IdentifyCaps(val dialogue: Boolean, val shazamAndroid: Boolean)
    suspend fun identifyCaps(): IdentifyCaps = runCatching {
        val o = getJson("/api/identify/capabilities")
        IdentifyCaps(o.optBoolean("dialogue"), o.optBoolean("shazamAndroid"))
    }.getOrDefault(IdentifyCaps(false, false))

    /** Permiso de ShazamKit (lo firma el server con la llave de Apple). */
    suspend fun shazamToken(): String = getJson("/api/identify/shazam-token").getString("token")

    /** Resultado de buscar una canción: las opciones y, si es de una banda sonora, la película o serie. */
    data class IdentifySearch(val results: List<IdentifyResult>, val related: List<IdentifyResult>)
    suspend fun identifyFull(type: String, query: String): IdentifySearch {
        val q = java.net.URLEncoder.encode(query, "UTF-8")
        val o = JSONObject(request("/api/identify?type=$type&q=$q", "GET"))
        return IdentifySearch(parseResults(o.optJSONArray("results")), parseResults(o.optJSONArray("related")))
    }

    /** Diálogo grabado: el server lo pasa a texto y busca la frase. */
    data class DialogueResult(val text: String, val results: List<IdentifyResult>, val note: String?)
    suspend fun identifyAudio(file: java.io.File, type: String): DialogueResult = withContext(Dispatchers.IO) {
        val conn = URL("$baseUrl/api/identify/audio?type=$type").openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 6000
            conn.readTimeout = 240000 // Whisper en el server puede tardar
            authHeader?.let { conn.setRequestProperty("Authorization", it) }
            conn.setRequestProperty("Content-Type", "audio/mp4")
            conn.doOutput = true
            conn.setFixedLengthStreamingMode(file.length())
            conn.outputStream.use { out -> file.inputStream().use { it.copyTo(out) } }
            val code = conn.responseCode
            val body = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            val o = runCatching { JSONObject(body) }.getOrDefault(JSONObject())
            if (code !in 200..299) throw Exception(o.optStringOrNull("error") ?: "El servidor respondió $code")
            DialogueResult(o.optString("text"), parseResults(o.optJSONArray("results")), o.optStringOrNull("note"))
        } finally { conn.disconnect() }
    }

    private fun parseResults(arr: org.json.JSONArray?): List<IdentifyResult> {
        if (arr == null) return emptyList()
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            IdentifyResult(o.optString("type"), o.optString("title"), o.optStringOrNull("artist"), o.optStringOrNull("album"),
                o.optStringOrNull("year"), o.optStringOrNull("original"), o.optStringOrNull("overview"), o.optStringOrNull("image"),
                o.optStringOrNull("extId"), o.optBoolean("have"))
        }
    }

    suspend fun createRequest(kind: String, artist: String, title: String, note: String,
                              year: String? = null, image: String? = null, extId: String? = null) {
        val body = JSONObject().put("kind", kind).put("artist", artist).put("title", title).put("note", note)
        year?.let { body.put("year", it) }
        image?.let { body.put("image", it) }
        extId?.let { body.put("extId", it) }
        request("/api/requests", "POST", body)
    }

    suspend fun updateRequest(id: String, status: String, adminNote: String = "") {
        request("/api/requests/$id", "PUT", JSONObject().put("status", status).put("adminNote", adminNote))
    }

    /** Corrige artista, nombre o año. Si con el nombre nuevo ya está en la biblioteca, el server lo pasa a «agregado». */
    suspend fun editRequest(id: String, artist: String?, title: String?, year: String?) {
        val body = JSONObject()
        artist?.let { body.put("artist", it) }
        title?.let { body.put("title", it) }
        year?.let { body.put("year", it) }
        request("/api/requests/$id", "PUT", body)
    }

    suspend fun deleteRequest(id: String) { request("/api/requests/$id", "DELETE") }

    // Alexa: vincular un Echo a este perfil con un código de 4 números.
    data class AlexaStatus(val linked: Int, val enabled: Boolean, val code: String?)
    private fun alexa(j: JSONObject) = AlexaStatus(j.optInt("linked"), j.optBoolean("enabled", true), j.optString("code").ifBlank { null })
    suspend fun alexaStatus() = alexa(getJson("/api/me/alexa"))
    suspend fun alexaCode() = alexa(JSONObject(request("/api/me/alexa", "POST")))
    suspend fun alexaUnlink() = alexa(JSONObject(request("/api/me/alexa", "DELETE")))

    // ---------- Descargas (contrato acordado con el servidor) ----------

    /** Pide al servidor que prepare el MP4 para descargar. q = original|1080|720|480. */
    fun downloadStartBlocking(id: String, q: String): String? = httpBlocking("$baseUrl/api/download/$id?q=$q", "POST").let { (code, body) ->
        when (code) { in 200..299, 202 -> null; else -> errorMessage(body) ?: "El servidor respondió $code" }
    }

    data class DownloadStatus(val ready: Boolean, val progress: Double, val size: Long, val error: String?)

    fun downloadStatusBlocking(id: String, q: String): DownloadStatus {
        val (code, body) = httpBlocking("$baseUrl/api/download/$id/status?q=$q", "GET")
        if (code !in 200..299) return DownloadStatus(false, 0.0, 0, errorMessage(body) ?: "El servidor respondió $code")
        val o = JSONObject(body)
        return DownloadStatus(o.optBoolean("ready"), o.optDouble("progress", 0.0), o.optLong("size"), o.optStringOrNull("error"))
    }

    fun downloadFileUrl(id: String, q: String) = "$baseUrl/download/$id?q=$q"

    private fun errorMessage(body: String): String? = runCatching { JSONObject(body).optStringOrNull("error") }.getOrNull()

    private fun httpBlocking(url: String, method: String, body: JSONObject? = null): Pair<Int, String> {
        val conn = URL(url).openConnection() as HttpURLConnection
        return try {
            conn.requestMethod = method
            conn.connectTimeout = 8000
            conn.readTimeout = 30000
            authHeader?.let { conn.setRequestProperty("Authorization", it) }
            conn.setRequestProperty("Accept", "application/json")
            if (method == "POST") {
                conn.doOutput = true
                if (body != null) conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { out -> body?.let { out.write(it.toString().toByteArray()) } }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            code to (stream?.bufferedReader()?.use { it.readText() } ?: "")
        } finally {
            conn.disconnect()
        }
    }

    // ---------- Avisos al celular (pedidos que llegaron y episodios nuevos) ----------
    data class Aviso(val id: String, val at: Long, val kind: String, val title: String, val body: String)
    data class AvisoPrefs(val pedidos: Boolean = true, val episodios: Boolean = true)
    data class Avisos(val avisos: List<Aviso>, val now: Long, val prefs: AvisoPrefs)

    private fun avisoPrefs(o: JSONObject?) = AvisoPrefs(o?.optBoolean("pedidos", true) ?: true, o?.optBoolean("episodios", true) ?: true)

    suspend fun avisos(since: Long = 0): Avisos {
        val o = getJson("/api/me/avisos?since=$since")
        val arr = o.optJSONArray("avisos") ?: JSONArray()
        val list = (0 until arr.length()).map { i ->
            val a = arr.getJSONObject(i)
            Aviso(a.optString("id"), a.optLong("at"), a.optString("kind"), a.optString("title"), a.optString("body"))
        }
        return Avisos(list, o.optLong("now"), avisoPrefs(o.optJSONObject("prefs")))
    }

    suspend fun saveAvisoPrefs(p: AvisoPrefs): AvisoPrefs =
        avisoPrefs(JSONObject(request("/api/me/avisos", "PUT", JSONObject().put("pedidos", p.pedidos).put("episodios", p.episodios))).optJSONObject("prefs"))

    suspend fun testAviso() { request("/api/me/avisos/prueba", "POST", JSONObject()) }

    /** Manda el registro de fallas de la app al servidor (⚙ → «Registro de fallas de las apps»). */
    suspend fun sendLog(device: String, version: String, text: String) {
        request("/api/applog", "POST", JSONObject().put("device", device).put("version", version).put("text", text))
    }

    // ---------- Inteligencia artificial (docs/inteligencia-artificial.md). Igual que Api.swift del iPhone. ----------
    /** Una frase dicha en una película o episodio, con el segundo donde se dice. */
    data class FraseHit(val id: String, val title: String, val sub: String, val showId: String?, val line: String, val t: Long)
    /** Una película (type "movie") o serie ("show") encontrada por lo que trata, o parecida a otra. */
    data class TitleHit(val type: String, val id: String, val title: String, val year: Int?)
    data class TitleHits(val mode: String, val results: List<TitleHit>)
    data class AntesEp(val id: String, val code: String, val title: String, val plot: String?)
    data class CastMember(val name: String, val character: String?, val photo: String?)
    /** Cómo va el ajuste automático de un subtítulo: nada, esperando, trabajando, listo o error. */
    data class SyncInfo(val state: String, val offset: Double, val scale: Double, val changed: Boolean, val error: String?)
    data class SoundSong(val id: String, val title: String, val artist: String, val why: String?)
    data class SoundList(val mode: String, val note: String?, val name: String?, val songs: List<SoundSong>, val playlistId: String?)

    private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8")
    private fun titleHits(o: JSONObject) = TitleHits(o.optString("mode"), o.optJSONArray("results").objects().map {
        TitleHit(it.optString("type"), it.optString("id"), it.optString("title"), it.optIntOrNull("year"))
    })
    private fun syncInfo(o: JSONObject) = SyncInfo(o.optString("state", "nada"), o.optDouble("offset", 0.0).takeIf { !it.isNaN() } ?: 0.0,
        o.optDouble("scale", 1.0).takeIf { !it.isNaN() } ?: 1.0, o.optBoolean("changed"), o.optStringOrNull("error"))
    private fun soundList(o: JSONObject) = SoundList(o.optString("mode"), o.optStringOrNull("note"), o.optStringOrNull("name"),
        o.optJSONArray("songs").objects().map { SoundSong(it.optString("id"), it.optString("title"), it.optString("artist"), it.optStringOrNull("why")) },
        o.optStringOrNull("playlistId"))

    suspend fun frases(q: String): List<FraseHit> = getJson("/api/frases?q=" + enc(q)).optJSONArray("results").objects().map {
        FraseHit(it.optString("id"), it.optString("title"), it.optString("sub"), it.optStringOrNull("showId"), it.optString("line"), it.optLong("t"))
    }
    suspend fun significado(q: String): TitleHits = titleHits(getJson("/api/significado?q=" + enc(q)))
    suspend fun parecidos(id: String): TitleHits = titleHits(getJson("/api/parecidos/$id"))
    suspend fun antes(id: String): List<AntesEp> = getJson("/api/antes/$id").optJSONArray("episodes").objects().map {
        AntesEp(it.optString("id"), it.optString("code"), it.optString("title"), it.optStringOrNull("plot"))
    }
    /** Reparto del episodio o la película; la foto ya viene como dirección completa. */
    suspend fun reparto(id: String): List<CastMember> = getJson("/api/reparto/$id").optJSONArray("cast").objects().map {
        CastMember(it.optString("name"), it.optStringOrNull("character"), it.optStringOrNull("photo")?.let { p -> baseUrl + p })
    }
    suspend fun adjustSubs(id: String, n: Int): SyncInfo = syncInfo(JSONObject(request("/api/subs/$id/$n/ajustar", "POST", JSONObject())))
    suspend fun syncInfo(id: String, n: Int): SyncInfo = syncInfo(getJson("/api/subs/$id/$n/ajustar"))
    suspend fun similarSongs(id: String): SoundList = soundList(getJson("/api/sonido/parecidas/$id"))
    suspend fun songRadio(id: String): SoundList = soundList(getJson("/api/sonido/radio/$id"))
    suspend fun songPath(from: String, to: String): SoundList = soundList(getJson("/api/sonido/camino?de=$from&a=$to"))
    /** Playlist por descripción; con save=true queda guardada en sus playlists. */
    suspend fun describePlaylist(text: String, save: Boolean): SoundList =
        soundList(JSONObject(request("/api/me/playlist-ia", "POST", JSONObject().put("text", text).put("save", save))))

    // ---------- Video y TV en vivo: guía, canales 24/7, filas de Inicio, escenas, clips, modo cine, trivia, grabar y Trakt ----------

    /** Un programa de la guía (o de un canal 24/7). Horas en milisegundos. */
    data class Program(val title: String, val sub: String?, val start: Long, val stop: Long, val itemId: String? = null) {
        companion object {
            fun from(o: JSONObject?): Program? = o?.let {
                Program(it.optString("title"), it.optStringOrNull("sub"), it.optLong("start"), it.optLong("stop"), it.optStringOrNull("itemId") ?: it.optStringOrNull("id"))
            }
        }
    }
    data class GuideRow(val id: String, val name: String?, val programs: List<Program>, val own: Boolean)
    data class Guide(val from: Long, val to: Long, val rows: List<GuideRow>)
    private fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

    /** Grilla de la guía: canales con guía XMLTV y los canales propios 24/7. */
    suspend fun tvGuide(hours: Int = 6): Guide {
        val o = getJson("/api/tv/guia/grilla?horas=$hours")
        val rows = o.optJSONArray("channels").objects().map { c -> GuideRow(c.optString("id"), null, c.optJSONArray("programs").objects().mapNotNull { Program.from(it) }, false) } +
            o.optJSONArray("propios").objects().map { c -> GuideRow(c.optString("id"), c.optStringOrNull("name"), c.optJSONArray("programs").objects().mapNotNull { Program.from(it) }, true) }
        return Guide(o.optLong("from"), o.optLong("to"), rows)
    }

    /** Canal propio 24/7 que arma el administrador (una serie, un género, una década o una saga). */
    data class OwnChannel(val id: String, val name: String, val number: String?, val count: Int, val poster: String?, val now: Program?, val next: Program?)
    suspend fun ownChannels(): List<OwnChannel> = getJson("/api/canales").optJSONArray("channels").objects().map { c ->
        OwnChannel(c.optString("id"), c.optString("name"), c.optStringOrNull("number"), c.optInt("count"), absolute(c.optStringOrNull("poster")),
            Program.from(c.optJSONObject("now")), Program.from(c.optJSONObject("next")))
    }
    /** Qué toca ahora en un canal 24/7 y desde qué segundo (horario fijo según la hora). */
    data class OnAir(val itemId: String, val title: String, val offset: Long, val endsAt: Long, val serverTime: Long)
    suspend fun ownChannelNow(id: String): OnAir = getJson("/api/canales/$id/ahora").let {
        OnAir(it.getString("itemId"), it.optString("title"), it.optLong("offset"), it.optLong("endsAt"), it.optLong("serverTime"))
    }
    fun ownChannelNowBlocking(id: String): OnAir? = runCatching {
        val (code, body) = httpBlocking("$baseUrl/api/canales/$id/ahora", "GET")
        if (code !in 200..299) return@runCatching null
        JSONObject(body).let { OnAir(it.getString("itemId"), it.optString("title"), it.optLong("offset"), it.optLong("endsAt"), it.optLong("serverTime")) }
    }.getOrNull()

    /** Filas de Inicio en el orden que dejó el administrador. kind: continuar | titulos | canales | escenas | recomendadas | recientes. */
    data class HomeRow(val key: String, val kind: String, val title: String, val ids: List<String>)
    suspend fun homeRows(): List<HomeRow> = getJson("/api/inicio").optJSONArray("rows").objects().map { r ->
        HomeRow(r.optString("key"), r.optString("kind"), r.optString("title"), r.optJSONArray("items").objects().map { it.optString("id") })
    }

    /** Escena guardada (máximo 60 s), mía o que un amigo me compartió. */
    data class Scene(val id: String, val itemId: String, val title: String, val sub: String?, val length: Int, val note: String?,
                     val status: String, val mine: Boolean, val from: String?, val url: String?, val poster: String?, val error: String?)
    private fun scene(o: JSONObject) = Scene(o.optString("id"), o.optString("itemId"), o.optString("title"), o.optStringOrNull("sub"),
        o.optInt("length"), o.optStringOrNull("note"), o.optString("status"), o.optBoolean("mine"), o.optStringOrNull("from"),
        o.optStringOrNull("url")?.let { withToken(baseUrl + it) }, absolute(o.optStringOrNull("poster")), o.optStringOrNull("error"))
    suspend fun scenes(): Pair<List<Scene>, List<Scene>> = getJson("/api/escenas").let { o ->
        o.optJSONArray("mine").objects().map { scene(it) } to o.optJSONArray("shared").objects().map { scene(it) }
    }
    fun saveSceneBlocking(itemId: String, start: Double, end: Double, note: String, to: List<String>): String? {
        val body = JSONObject().put("itemId", itemId).put("start", start).put("end", end).put("note", note).put("to", JSONArray(to))
        val (code, text) = httpBlocking("$baseUrl/api/escenas", "POST", body)
        return if (code in 200..299) null else errorMessage(text) ?: "El servidor respondió $code"
    }
    suspend fun deleteScene(id: String) { request("/api/escenas/$id", "DELETE") }

    /** Feed vertical de clips: escenas que me compartieron y pedazos de tráileres propios. */
    data class Clip(val kind: String, val id: String, val itemId: String, val title: String, val sub: String?, val url: String, val poster: String?)
    suspend fun clips(): List<Clip> = getJson("/api/clips").optJSONArray("clips").objects().map { c ->
        Clip(c.optString("kind"), c.optString("id"), c.optString("itemId"), c.optString("title"), c.optStringOrNull("sub"),
            withToken(baseUrl + c.optString("url")), absolute(c.optStringOrNull("poster")))
    }

    /** Modo cine: tráileres de otras películas de la biblioteca para antes de la película. */
    data class CinemaTrailer(val id: String, val title: String, val year: Int?, val url: String)
    fun cinemaBlocking(movieId: String): List<CinemaTrailer> = runCatching {
        val (code, body) = httpBlocking("$baseUrl/api/cine/$movieId", "GET")
        if (code !in 200..299) return@runCatching emptyList()
        val o = JSONObject(body)
        if (!o.optBoolean("on")) return@runCatching emptyList()
        o.optJSONArray("trailers").objects().map { t ->
            CinemaTrailer(t.optString("id"), t.optString("title"), t.optInt("year").takeIf { it > 0 }, withToken(baseUrl + t.optString("url")))
        }
    }.getOrDefault(emptyList())

    /** Trivia de la biblioteca: la tele muestra el código y los celulares contestan. */
    data class TriviaPlayer(val name: String, val score: Int, val me: Boolean, val answered: Boolean, val ok: Boolean?)
    data class TriviaQuestion(val text: String, val detail: String?, val options: List<String>, val itemId: String?, val answer: Int?, val endsAt: Long?)
    data class Trivia(val code: String, val state: String, val isHost: Boolean, val hostName: String, val index: Int, val total: Int,
                      val question: TriviaQuestion?, val timeLeft: Int?, val players: List<TriviaPlayer>, val joined: Boolean, val myScore: Int, val myChoice: Int?)
    private fun trivia(o: JSONObject): Trivia {
        val q = o.optJSONObject("question")
        val me = o.optJSONObject("me")
        return Trivia(o.optString("code"), o.optString("state"), o.optBoolean("isHost"), o.optString("hostName"), o.optInt("index", -1), o.optInt("total"),
            q?.let { TriviaQuestion(it.optString("text"), it.optStringOrNull("detail"), it.optJSONArray("options").strings(), it.optStringOrNull("itemId"),
                if (it.isNull("answer")) null else it.optInt("answer"), if (it.isNull("endsAt")) null else it.optLong("endsAt")) },
            if (o.isNull("timeLeft")) null else o.optInt("timeLeft"),
            o.optJSONArray("players").objects().map { p -> TriviaPlayer(p.optString("name"), p.optInt("score"), p.optBoolean("me"), p.optBoolean("answered"),
                if (p.isNull("ok")) null else p.optBoolean("ok")) },
            me?.optBoolean("joined") == true, me?.optInt("score") ?: 0, me?.takeIf { !it.isNull("answered") && it.has("answered") }?.optInt("answered"))
    }
    suspend fun triviaCreate(count: Int = 10): Trivia = trivia(JSONObject(request("/api/trivia", "POST", JSONObject().put("count", count))))
    suspend fun triviaGet(code: String): Trivia = trivia(getJson("/api/trivia/$code"))
    suspend fun triviaJoin(code: String): Trivia = trivia(JSONObject(request("/api/trivia/$code/unirse", "POST", JSONObject())))
    suspend fun triviaLeave(code: String) { runCatching { request("/api/trivia/$code/salir", "POST", JSONObject()) } }
    suspend fun triviaAnswer(code: String, q: Int, choice: Int): Trivia =
        trivia(JSONObject(request("/api/trivia/$code/responder", "POST", JSONObject().put("q", q).put("choice", choice))))
    /** empezar | siguiente | otra (solo quien armó el juego). */
    suspend fun triviaControl(code: String, action: String): Trivia = trivia(JSONObject(request("/api/trivia/$code/$action", "POST", JSONObject())))

    /** Grabaciones de TV en vivo (se copian sin convertir y entran a la biblioteca «Grabaciones de TV»). */
    data class Recording(val id: String, val channelName: String, val title: String, val start: Long, val end: Long, val status: String, val by: String?, val error: String?)
    data class Recordings(val list: List<Recording>, val channels: List<Pair<String, String>>, val ffmpeg: Boolean)
    suspend fun recordings(): Recordings = getJson("/api/grabaciones").let { o ->
        Recordings(o.optJSONArray("recordings").objects().map { r ->
            Recording(r.optString("id"), r.optString("channelName"), r.optString("title"), r.optLong("start"), r.optLong("end"), r.optString("status"),
                r.optStringOrNull("by"), r.optStringOrNull("error"))
        }, o.optJSONArray("channels").objects().map { it.optString("id") to it.optString("name") }, o.optBoolean("ffmpeg"))
    }
    suspend fun record(channelId: String, start: Long, end: Long, title: String) {
        request("/api/grabaciones", "POST", JSONObject().put("channelId", channelId).put("start", start).put("end", end).put("title", title))
    }
    suspend fun cancelRecording(id: String) { request("/api/grabaciones/$id", "DELETE") }

    /** Trakt (lo visto se marca solo) y Letterboxd (CSV para importar). */
    data class TraktStatus(val configured: Boolean, val connected: Boolean, val name: String?, val lastSync: Long?, val code: String?, val url: String?, val error: String?)
    private fun traktStatus(o: JSONObject) = o.optJSONObject("pending").let { p ->
        TraktStatus(o.optBoolean("configured"), o.optBoolean("connected"), o.optStringOrNull("name"), o.optLong("lastSync").takeIf { it > 0 },
            p?.optStringOrNull("code"), p?.optStringOrNull("url"), o.optStringOrNull("error"))
    }
    suspend fun trakt(): TraktStatus = traktStatus(getJson("/api/me/trakt"))
    suspend fun traktConnect(): TraktStatus = traktStatus(JSONObject(request("/api/me/trakt", "POST", JSONObject())))
    suspend fun traktDisconnect(): TraktStatus = traktStatus(JSONObject(request("/api/me/trakt", "DELETE")))
    suspend fun traktSync() { request("/api/me/trakt/sincronizar", "POST", JSONObject()) }
    fun letterboxdUrl(): String = withToken("$baseUrl/api/me/letterboxd.csv")

    /** Fondos de películas y series para el protector de pantalla. */
    data class Backdrop(val id: String, val title: String, val year: Int?, val tagline: String?, val image: String)
    fun backdropsBlocking(): List<Backdrop> = runCatching {
        val (code, body) = httpBlocking("$baseUrl/api/fondos", "GET")
        if (code !in 200..299) return@runCatching emptyList()
        JSONObject(body).optJSONArray("fondos").objects().map { f ->
            Backdrop(f.optString("id"), f.optString("title"), f.optInt("year").takeIf { it > 0 }, f.optStringOrNull("tagline"), withToken(baseUrl + f.optString("image")))
        }
    }.getOrDefault(emptyList())

    internal suspend fun getJson(path: String) = JSONObject(request(path, "GET"))

    internal suspend fun request(path: String, method: String, body: JSONObject? = null, auth: Boolean = true): String = withContext(Dispatchers.IO) {
        val conn = URL(baseUrl + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 6000
            conn.readTimeout = if (path.startsWith("/api/me/playlists/import")) 120000
                else if (path.startsWith("/api/servicios-ia/resumen") || path.startsWith("/api/servicios-ia/asistente")) 240000 // la IA del mini PC es lenta
                else 60000
            if (auth) authHeader?.let { conn.setRequestProperty("Authorization", it) }
            conn.setRequestProperty("Accept", "application/json")
            if (method == "POST" || method == "PUT") {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { out -> body?.let { out.write(it.toString().toByteArray()) } }
            }
            when (val code = conn.responseCode) {
                401 -> {
                    val err = runCatching { conn.errorStream?.bufferedReader()?.use { it.readText() } }.getOrNull()
                    // El servidor pide el código de dos pasos (needsCode) con su mensaje.
                    val o = err?.let { runCatching { JSONObject(it) }.getOrNull() }
                    if (o?.optBoolean("needsCode") == true) throw NeedsCodeException(o.optString("error").ifBlank { "Escribe el código de tu app autenticadora" })
                    throw AuthException(err?.contains("needsLogin") == true || token.isNotEmpty())
                }
                404 -> throw NotFoundException()
                in 200..299 -> conn.inputStream.bufferedReader().use { it.readText() }
                else -> {
                    // El servidor explica el problema en {"error": "..."} (p. ej. 403 o 429 al entrar).
                    val msg = runCatching { JSONObject(conn.errorStream.bufferedReader().use { it.readText() }).optString("error") }.getOrNull()
                    throw ApiHttpException(code, msg?.takeIf { it.isNotBlank() } ?: "El servidor respondió $code")
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    /** Manda bytes tal cual (el micrófono de la fiesta: audio de 16 kHz en pedacitos). */
    internal suspend fun postBytes(path: String, bytes: ByteArray): Unit = withContext(Dispatchers.IO) {
        val conn = URL(baseUrl + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 6000
            conn.readTimeout = 15000
            authHeader?.let { conn.setRequestProperty("Authorization", it) }
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/octet-stream")
            conn.outputStream.use { it.write(bytes) }
            if (conn.responseCode !in 200..299) throw Exception("El servidor respondió ${conn.responseCode}")
            runCatching { conn.inputStream.use { it.readBytes() } }
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        const val DEFAULT_PORT = 8080

        /** Lo que contesta /api/setup: las otras direcciones que anuncia el servidor. */
        data class Probe(val publicUrl: String, val privateUrl: String, val lanUrls: List<String> = emptyList())

        /**
         * ¿Responde TicoVibes en esta dirección antes de [timeoutMs]? null = no contesta.
         * [strict]: exigir que sea TicoVibes (al buscar en la red de la casa).
         */
        fun probe(serverUrl: String, timeoutMs: Int = 2500, strict: Boolean = false): Probe? = runCatching {
            val conn = URL(normalize(serverUrl) + "/api/setup").openConnection() as HttpURLConnection
            try {
                conn.connectTimeout = timeoutMs; conn.readTimeout = timeoutMs
                if (conn.responseCode !in 200..299) return@runCatching null
                val o = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                if (strict && !o.has("needsSetup")) return@runCatching null
                val lan = o.optJSONArray("lanUrls")
                Probe(if (o.isNull("publicUrl")) "" else o.optString("publicUrl", ""),
                      if (o.isNull("privateUrl")) "" else o.optString("privateUrl", ""),
                      (0 until (lan?.length() ?: 0)).map { lan!!.optString(it) }.filter { it.isNotBlank() })
            } finally { conn.disconnect() }
        }.getOrNull()

        /** "192.168.1.10" -> "http://192.168.1.10:8080" */
        fun normalize(input: String): String {
            var s = input.trim().trimEnd('/')
            if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://$s"
            val hostPart = s.substringAfter("://").substringBefore('/')
            // Sin puerto y por http: el de TicoVibes. Por https (Cloudflare/Tailscale) se deja el 443.
            if (!hostPart.contains(':') && s.startsWith("http://")) {
                val scheme = s.substringBefore("://")
                val rest = s.substringAfter("://").substringAfter('/', "")
                s = "$scheme://$hostPart:$DEFAULT_PORT" + if (rest.isNotEmpty()) "/$rest" else ""
            }
            return s
        }
    }
}

/** Páginas de pantalla autorizadas; una respuesta anterior sin protocolo se distingue de un error. */
class LegacyCatalogException : Exception("Servidor sin consultas de catálogo")
data class CatalogPage(val rows: List<JSONObject>, val offset: Int, val total: Int, val nextOffset: Int?, val snapshot: String)

suspend fun Api.catalogPage(view: String, offset: Int = 0, snapshot: String? = null,
                            id: String? = null, limit: Int = 60, q: String? = null, sort: String? = null,
                            genre: String? = null, mine: Boolean = false, atmos: Boolean = false): CatalogPage {
    require(view in setOf("movies", "shows", "episodes", "albums", "artists", "music", "tracks") && (id == null || id.matches(Regex("[A-Za-z0-9_-]{1,80}"))))
    require(snapshot == null || snapshot.matches(Regex("[A-Za-z0-9_-]{43}")))
    require(limit in 1..120 && offset in 0..2000000 && (offset == 0 || snapshot != null))
    fun encoded(value: String) = java.net.URLEncoder.encode(value, "UTF-8")
    val body = getJson("/api/library?view=$view&limit=$limit&offset=$offset" +
        (snapshot?.let { "&snapshot=$it" } ?: "") + (id?.let { "&id=$it" } ?: "") +
        (q?.takeIf { it.isNotBlank() }?.let { "&q=" + encoded(it.take(160)) } ?: "") +
        (sort?.let { "&sort=" + encoded(it) } ?: "") +
        (genre?.takeIf { it.isNotBlank() }?.let { "&genre=" + encoded(it.take(80)) } ?: "") +
        (if (mine) "&mine=1" else "") + (if (atmos) "&atmos=1" else ""))
    if (!body.has("rows") && !body.has("page") && body.optJSONArray("items") != null) throw LegacyCatalogException()
    val p = body.getJSONObject("page")
    val rows = body.getJSONArray("rows").let { a -> List(a.length()) { a.getJSONObject(it) } }
    val tag = p.getString("snapshot")
    val total = p.getInt("total")
    val next = if (p.isNull("nextOffset")) null else p.getInt("nextOffset")
    require(p.has("nextOffset") && p.getInt("offset") == offset && p.getInt("limit") == limit &&
        total in offset..2000000 && tag.matches(Regex("[A-Za-z0-9_-]{43}")) && (snapshot == null || snapshot == tag) &&
        rows.size == minOf(limit, total - offset) &&
        rows.map { it.getString("id").also { value -> require(value.isNotBlank()) } }.toSet().size == rows.size &&
        next == (offset + rows.size).takeIf { it < total }) { "Respuesta inválida del catálogo" }
    return CatalogPage(rows, offset, total, next, tag)
}

/** Carga puntual cuando un título nuevo todavía no está en la copia local. */
suspend fun Api.catalogDetail(id: String, series: Boolean): Library {
    require(id.matches(Regex("[A-Za-z0-9_-]{1,80}")))
    val info = getJson("/api/library?view=detail&id=$id").getJSONObject("row")
    require(info.getString("id") == id)
    val items = JSONArray()
    val shows = JSONArray()
    if (!series) items.put(info)
    else {
        shows.put(info)
        var offset = 0
        var snapshot: String? = null
        var total: Int? = null
        val ids = mutableSetOf<String>()
        while (true) {
            val p = catalogPage("episodes", offset, snapshot, id, 120)
            require(total == null || total == p.total)
            for (row in p.rows) {
                require(row.getString("showId") == id && ids.add(row.getString("id")))
                items.put(row)
            }
            total = p.total
            offset = p.nextOffset ?: break
            snapshot = p.snapshot
        }
        require(items.length() > 0) { "No hay episodios disponibles" }
    }
    return Library.fromJson(JSONObject().put("items", items).put("shows", shows))
}


// Una cola se materializa sólo al elegir un grupo o una acción explícita.
suspend fun Api.catalogTracks(id: String, mine: Boolean = false): List<MediaItem> {
    val rows = mutableListOf<MediaItem>()
    val seen = mutableSetOf<String>()
    var offset = 0
    var snapshot: String? = null
    var total: Int? = null
    while (true) {
        val p = catalogPage("tracks", offset, snapshot, id, 120, mine = mine)
        require(total == null || total == p.total)
        for (row in p.rows) {
            val item = MediaItem.fromJson(row)
            require(item.isAudio && seen.add(item.id))
            rows.add(item)
        }
        total = p.total
        offset = p.nextOffset ?: break
        snapshot = p.snapshot
    }
    return rows
}

/** Resuelve únicamente los IDs pedidos, conservando su orden y omitiendo IDs no autorizados. */
suspend fun Api.catalogDetails(ids: List<String>): List<MediaItem> {
    val requested = ids.distinct()
    require(requested.all { it.matches(Regex("[A-Za-z0-9_-]{1,80}")) })
    val found = mutableMapOf<String, MediaItem>()
    for (batch in requested.chunked(60)) {
        val body = getJson("/api/library?view=details&ids=" + batch.joinToString(","))
        if (!body.has("rows") && body.has("items")) throw LegacyCatalogException()
        val rows = body.getJSONArray("rows")
        require(rows.length() <= batch.size) { "Respuesta inválida del catálogo" }
        val allowed = batch.toSet()
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val id = row.getString("id")
            require(id in allowed && id !in found) { "Respuesta inválida del catálogo" }
            found[id] = MediaItem.fromJson(row)
        }
    }
    return requested.mapNotNull { found[it] }
}

/** La representación de Inicio es independiente de la caché íntegra legada. */
data class HomeCatalog(val library: Library, val movies: List<JSONObject>, val shows: List<JSONObject>,
                       val albums: List<JSONObject>, val artists: List<JSONObject>, val genres: List<String>)

suspend fun Api.catalogHome(): HomeCatalog {
    val body = getJson("/api/library?view=home&boot=1")
    if (!body.has("context") && body.optJSONArray("items") != null) throw LegacyCatalogException()
    fun list(key: String): List<JSONObject> {
        val a = body.getJSONArray(key)
        require(a.length() <= 24)
        return List(a.length()) { a.getJSONObject(it) }.also { rows ->
            require(rows.map { it.getString("id") }.toSet().size == rows.size)
        }
    }
    val movies = list("movies")
    val shows = list("shows")
    val albums = list("albums")
    val artists = list("artists")
    val context = body.getJSONObject("context")
    require(!context.has("items"))
    val genres = body.getJSONArray("genres").let { a ->
        require(a.length() <= 12)
        List(a.length()) { a.getJSONObject(it).getString("name") }
    }
    val lib = Library.fromJson(JSONObject(context.toString()).put("items", JSONArray(movies))
        .put("shows", JSONArray(shows)).put("seVaPronto", body.getJSONArray("leaving")))
    return HomeCatalog(lib.copy(catalogOnly = true), movies, shows, albums, artists, genres)
}
