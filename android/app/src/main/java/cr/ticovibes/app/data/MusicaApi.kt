package cr.ticovibes.app.data

import org.json.JSONArray
import org.json.JSONObject

// Lo nuevo de la música (igual que el iPhone: Core/Musica.swift, y la web: musica.js): seguir en otro aparato,
// fijados, carpetas, posponer y excluir, playlists inteligentes, letras traducidas, meta diaria y marcadores,
// resúmenes de la semana y el mes, y la fiesta. Las rutas están en src/rutas-musica.js.

private fun JSONArray?.objs(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).map { getJSONObject(it) }
private fun JSONArray?.strs(): List<String> = if (this == null) emptyList() else (0 until length()).map { optString(it) }
private fun JSONObject.s(k: String): String? = if (isNull(k)) null else optString(k).ifEmpty { null }
private fun JSONObject.d(k: String): Double? = if (isNull(k) || !has(k)) null else optDouble(k).takeIf { !it.isNaN() }

/** La fila de un aparato: canciones, cuál suena y por dónde iba. */
data class CloudQueueState(
    val deviceId: String?, val device: String?, val ids: List<String>, val index: Int, val position: Double?,
    val shuffled: Boolean, val at: Double?, val title: String?, val artist: String?, val count: Int?,
) {
    companion object {
        fun fromJson(o: JSONObject) = CloudQueueState(o.s("deviceId"), o.s("device"), o.optJSONArray("ids").strs(), o.optInt("index"),
            o.d("position"), o.optBoolean("shuffled"), o.d("at"), o.s("title"), o.s("artist"), if (o.has("count")) o.optInt("count") else null)
    }
}
data class CloudQueues(val cola: CloudQueueState?, val colas: List<CloudQueueState>, val otroAparato: Boolean)

/** Algo fijado arriba en Música: playlist, album (clave de la web), artista o inteligente. */
data class MusicPin(val type: String, val id: String, val name: String) {
    val key: String get() = "$type|$id"
    companion object { fun fromJson(o: JSONObject) = MusicPin(o.optString("type"), o.optString("id"), o.optString("name")) }
}
data class PlaylistFolder(val id: String, val name: String, val playlists: List<String>) {
    companion object { fun fromJson(o: JSONObject) = PlaylistFolder(o.optString("id"), o.optString("name"), o.optJSONArray("playlists").strs()) }
}

/** Valor de una regla: texto, número, rango (dos números) o nada (null). */
data class SmartRule(val field: String, val op: String, val value: Any?) {
    fun toJson(): JSONObject = JSONObject().put("field", field).put("op", op).put("value", when (value) {
        null -> JSONObject.NULL
        is List<*> -> JSONArray(value)
        else -> value
    })
    val valueLabel: String get() = when (val v = value) {
        null -> ""
        is Double -> if (v % 1.0 == 0.0) v.toLong().toString() else v.toString()
        is List<*> -> v.joinToString(" y ") { (it as? Double)?.toLong()?.toString() ?: it.toString() }
        else -> v.toString()
    }
    companion object {
        fun fromJson(o: JSONObject): SmartRule {
            val v: Any? = when (val raw = o.opt("value")) {
                null, JSONObject.NULL -> null
                is Number -> raw.toDouble()
                is JSONArray -> (0 until raw.length()).map { raw.optDouble(it) }
                else -> raw.toString()
            }
            return SmartRule(o.optString("field"), o.optString("op"), v)
        }
    }
}
data class SmartPlaylist(val id: String, val name: String, val match: String, val rules: List<SmartRule>, val sort: String, val limit: Int, val count: Int? = null) {
    fun body(): JSONObject = JSONObject().put("name", name).put("match", match).put("sort", sort).put("limit", limit)
        .put("rules", JSONArray(rules.map { it.toJson() }))
    companion object {
        fun fromJson(o: JSONObject) = SmartPlaylist(o.optString("id"), o.optString("name"), o.optString("match", "all"),
            o.optJSONArray("rules").objs().map { SmartRule.fromJson(it) }, o.optString("sort", "azar"), o.optInt("limit", 100),
            if (o.has("count")) o.optInt("count") else null)
    }
}
data class SmartOp(val id: String, val label: String, val input: String)
data class SmartField(val id: String, val label: String, val ops: List<SmartOp>)
data class SmartOptions(val fields: List<SmartField>, val sorts: List<Pair<String, String>>) {
    fun inputOf(r: SmartRule): String = fields.firstOrNull { it.id == r.field }?.ops?.firstOrNull { it.id == r.op }?.input ?: "texto"
    fun text(r: SmartRule): String {
        val f = fields.firstOrNull { it.id == r.field }
        val op = f?.ops?.firstOrNull { it.id == r.op }
        return listOf(f?.label ?: r.field, op?.label ?: r.op, r.valueLabel).filter { it.isNotEmpty() }.joinToString(" ")
    }
}

data class ListenBookmark(val id: String, val key: String, val t: Double, val track: Int?, val note: String?, val title: String?) {
    companion object {
        fun fromJson(o: JSONObject) = ListenBookmark(o.optString("id"), o.optString("key"), o.optDouble("t", 0.0),
            if (o.isNull("track") || !o.has("track")) null else o.optInt("track"), o.s("note"), o.s("title"))
    }
}
data class GoalDay(val date: String, val minutes: Int, val done: Boolean)
data class ListenGoal(val goal: Int, val today: Int, val streak: Int, val doneToday: Boolean, val week: List<GoalDay>) {
    companion object {
        fun fromJson(o: JSONObject) = ListenGoal(o.optInt("goal"), o.optInt("today"), o.optInt("streak"), o.optBoolean("doneToday"),
            o.optJSONArray("week").objs().map { GoalDay(it.optString("date"), it.optInt("minutes"), it.optBoolean("done")) })
    }
}
data class FeedAuto(val id: String, val auto: Boolean, val downloaded: Int)

data class PeriodSong(val id: String, val title: String, val artist: String?, val plays: Int) {
    companion object { fun fromJson(o: JSONObject) = PeriodSong(o.optString("id"), o.optString("title"), o.s("artist"), o.optInt("plays")) }
}
data class PeriodGroup(val name: String, val artist: String?, val plays: Int, val cover: String?)
data class PeriodDay(val date: String, val minutes: Int)
data class PeriodSummary(
    val kind: String, val offset: Int, val title: String, val complete: Boolean, val minutes: Int, val plays: Int,
    val songs: Int, val artists: Int, val topSongs: List<PeriodSong>, val topArtists: List<PeriodGroup>, val topAlbums: List<PeriodGroup>,
    val days: List<PeriodDay>, val bestDay: PeriodDay?,
) {
    companion object {
        private fun group(o: JSONObject) = PeriodGroup(o.optString("name"), o.s("artist"), o.optInt("plays"), o.s("cover"))
        private fun day(o: JSONObject) = PeriodDay(o.optString("date"), o.optInt("minutes"))
        fun fromJson(o: JSONObject) = PeriodSummary(o.optString("kind"), o.optInt("offset"), o.optString("title"), o.optBoolean("complete"),
            o.optInt("minutes"), o.optInt("plays"), o.optInt("songs"), o.optInt("artists"),
            o.optJSONArray("topSongs").objs().map { PeriodSong.fromJson(it) }, o.optJSONArray("topArtists").objs().map { group(it) },
            o.optJSONArray("topAlbums").objs().map { group(it) }, o.optJSONArray("days").objs().map { day(it) },
            o.optJSONObject("bestDay")?.let { day(it) })
    }
}
data class OnThisDayYear(val year: Int, val ago: Int, val minutes: Int, val songs: List<PeriodSong>)
data class AlbumBirthday(val album: String, val artist: String, val released: String, val years: Int, val cover: String, val songs: List<String>)
data class OnThisDay(val date: String, val years: List<OnThisDayYear>, val albums: List<AlbumBirthday>)

/** Traducción o pronunciación de una letra: una línea por cada línea de la letra. */
data class LyricsExtra(val found: Boolean, val lines: List<String>, val to: String?, val source: String?, val lang: String?, val kanji: Boolean)

data class FiestaReaction(val n: Int, val emoji: String, val by: String?)
data class FiestaState(
    val code: String, val version: Int, val ended: Boolean, val hostName: String?, val isHost: Boolean,
    val queue: List<String>, val index: Int, val current: String?, val addedBy: Map<String, String>, val limit: Int?,
    val reactions: List<FiestaReaction>, val emojis: List<String>, val singer: String?,
    /** Por dónde recibe la tele la voz directa (sin pasar por el servidor). null = la tele es la página web. */
    val direct: FiestaDirect? = null,
    /** La llave de la voz directa: la reciben solo quien canta y la tele. */
    val micKey: String? = null, val joinUrl: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject): FiestaState {
            val by = o.optJSONObject("addedBy")
            return FiestaState(o.optString("code"), o.optInt("version", -1), o.optBoolean("ended"), o.s("hostName"), o.optBoolean("isHost"),
                o.optJSONArray("queue").strs(), o.optInt("index"), o.s("current"),
                by?.keys()?.asSequence()?.associateWith { by.optString(it) }.orEmpty(), if (o.has("limit")) o.optInt("limit") else null,
                o.optJSONArray("reactions").objs().map { FiestaReaction(it.optInt("n"), it.optString("emoji"), it.s("by")) },
                o.optJSONArray("emojis").strs(), o.optJSONObject("singer")?.s("name"),
                o.optJSONObject("direct")?.let { FiestaDirect(it.optJSONArray("hosts").strs(), it.optInt("port")) }, o.s("micKey"), o.s("joinUrl"))
        }
    }
}
data class FiestaDirect(val hosts: List<String>, val port: Int)
data class FiestaOpen(val code: String, val hostName: String)
data class FiestaList(val mine: FiestaState?, val open: List<FiestaOpen>)

private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8")

// ---------- Seguir en otro aparato ----------
suspend fun Api.cloudQueues(device: String): CloudQueues = getJson("/api/me/cola?aparato=${enc(device)}").let { o ->
    CloudQueues(o.optJSONObject("cola")?.let { CloudQueueState.fromJson(it) }, o.optJSONArray("colas").objs().map { CloudQueueState.fromJson(it) },
        o.optBoolean("otroAparato"))
}
suspend fun Api.saveCloudQueue(body: JSONObject) { request("/api/me/cola", "PUT", body) }
suspend fun Api.restoreCloudQueue(i: Int, device: String): CloudQueueState =
    CloudQueueState.fromJson(JSONObject(request("/api/me/cola/historial/$i", "POST", JSONObject().put("deviceId", device))))

// ---------- Fijados y carpetas ----------
private fun pinsOf(o: JSONObject) = o.optJSONArray("pins").objs().map { MusicPin.fromJson(it) }
private fun foldersOf(o: JSONObject) = o.optJSONArray("folders").objs().map { PlaylistFolder.fromJson(it) }
suspend fun Api.pins(): List<MusicPin> = pinsOf(getJson("/api/me/fijados"))
suspend fun Api.togglePin(p: MusicPin): List<MusicPin> =
    pinsOf(JSONObject(request("/api/me/fijados/alternar", "POST", JSONObject().put("type", p.type).put("id", p.id).put("name", p.name))))
suspend fun Api.folders(): List<PlaylistFolder> = foldersOf(getJson("/api/me/carpetas"))
suspend fun Api.createFolder(name: String, playlists: List<String> = emptyList()): List<PlaylistFolder> =
    foldersOf(JSONObject(request("/api/me/carpetas", "POST", JSONObject().put("name", name).put("playlists", JSONArray(playlists)))))
suspend fun Api.changeFolder(id: String, name: String? = null, playlists: List<String>? = null): List<PlaylistFolder> {
    val body = JSONObject()
    if (name != null) body.put("name", name)
    if (playlists != null) body.put("playlists", JSONArray(playlists))
    return foldersOf(JSONObject(request("/api/me/carpetas/$id", "PUT", body)))
}
suspend fun Api.deleteFolder(id: String): List<PlaylistFolder> = foldersOf(JSONObject(request("/api/me/carpetas/$id", "DELETE")))

// ---------- Posponer, excluir y álbumes al azar ----------
suspend fun Api.snoozedSongs(): List<Pair<String, Double?>> =
    getJson("/api/me/pospuestas").optJSONArray("songs").objs().map { it.optString("id") to it.d("until") }
suspend fun Api.snooze(id: String, days: Int = 30) { request("/api/me/pospuestas/$id", "POST", JSONObject().put("days", days)) }
suspend fun Api.unsnooze(id: String) { request("/api/me/pospuestas/$id", "DELETE") }
suspend fun Api.excludePlay(id: String) { request("/api/me/excluir/$id", "POST", JSONObject()) }
suspend fun Api.albumShuffle(mine: Boolean): List<String> = getJson("/api/me/albumes-aleatorio${if (mine) "?mia=1" else ""}").optJSONArray("ids").strs()

// ---------- Playlists inteligentes ----------
suspend fun Api.smartOptions(): SmartOptions = getJson("/api/me/inteligentes/opciones").let { o ->
    SmartOptions(
        o.optJSONArray("fields").objs().map { f ->
            SmartField(f.optString("id"), f.optString("label"), f.optJSONArray("ops").objs().map { SmartOp(it.optString("id"), it.optString("label"), it.optString("input")) })
        },
        o.optJSONArray("sorts").objs().map { it.optString("id") to it.optString("label") },
    )
}
suspend fun Api.smartPlaylists(): List<SmartPlaylist> = getJson("/api/me/inteligentes").optJSONArray("playlists").objs().map { SmartPlaylist.fromJson(it) }
suspend fun Api.smartPlaylist(id: String): Pair<SmartPlaylist, List<String>> = getJson("/api/me/inteligentes/$id").let {
    SmartPlaylist.fromJson(it.getJSONObject("playlist")) to it.optJSONArray("songs").strs()
}
suspend fun Api.saveSmart(p: SmartPlaylist, isNew: Boolean): SmartPlaylist = SmartPlaylist.fromJson(JSONObject(
    if (isNew) request("/api/me/inteligentes", "POST", p.body()) else request("/api/me/inteligentes/${p.id}", "PUT", p.body())))
suspend fun Api.trySmart(p: SmartPlaylist): Int = JSONObject(request("/api/me/inteligentes/probar", "POST", p.body())).optInt("count")
suspend fun Api.deleteSmart(id: String) { request("/api/me/inteligentes/$id", "DELETE") }

// ---------- Audiolibros y podcasts ----------
suspend fun Api.bookmarks(key: String? = null): List<ListenBookmark> =
    getJson("/api/me/marcadores${key?.let { "?key=" + enc(it) } ?: ""}").optJSONArray("bookmarks").objs().map { ListenBookmark.fromJson(it) }
suspend fun Api.addBookmark(key: String, t: Double, track: Int?, note: String, title: String): ListenBookmark {
    val body = JSONObject().put("key", key).put("t", t).put("note", note).put("title", title)
    if (track != null) body.put("track", track)
    return ListenBookmark.fromJson(JSONObject(request("/api/me/marcadores", "POST", body)))
}
suspend fun Api.editBookmark(id: String, note: String): ListenBookmark =
    ListenBookmark.fromJson(JSONObject(request("/api/me/marcadores/$id", "PUT", JSONObject().put("note", note))))
suspend fun Api.deleteBookmark(id: String) { request("/api/me/marcadores/$id", "DELETE") }
suspend fun Api.listenGoal(): ListenGoal = ListenGoal.fromJson(getJson("/api/me/meta-escucha"))
suspend fun Api.setListenGoal(minutes: Int): ListenGoal = ListenGoal.fromJson(JSONObject(request("/api/me/meta-escucha", "PUT", JSONObject().put("minutes", minutes))))
suspend fun Api.podcastAutos(): List<FeedAuto> = getJson("/api/me/podcasts").optJSONArray("podcasts").objs().map {
    FeedAuto(it.optString("id"), if (it.isNull("auto") || !it.has("auto")) true else it.optBoolean("auto"), it.optJSONArray("downloaded")?.length() ?: 0)
}
suspend fun Api.setPodcastAuto(id: String, on: Boolean) { request("/api/me/podcasts/$id/auto", "PUT", JSONObject().put("auto", on)) }

// ---------- Resúmenes ----------
suspend fun Api.periodSummary(kind: String, back: Int): PeriodSummary = PeriodSummary.fromJson(getJson("/api/me/resumen/periodo?tipo=$kind&atras=$back"))
suspend fun Api.onThisDay(): OnThisDay = getJson("/api/me/un-dia-como-hoy").let { o ->
    OnThisDay(o.optString("date"),
        o.optJSONArray("years").objs().map { y -> OnThisDayYear(y.optInt("year"), y.optInt("ago"), y.optInt("minutes"), y.optJSONArray("songs").objs().map { PeriodSong.fromJson(it) }) },
        o.optJSONArray("albums").objs().map { a -> AlbumBirthday(a.optString("album"), a.optString("artist"), a.optString("released"), a.optInt("years"), a.optString("cover"), a.optJSONArray("songs").strs()) })
}

// ---------- Letras ----------
private fun lyricsExtra(o: JSONObject) = LyricsExtra(o.optBoolean("found"), o.optJSONArray("lines").strs(), o.s("to"), o.s("source"), o.s("lang"), o.optBoolean("kanji"))
suspend fun Api.lyricsTranslation(id: String): LyricsExtra = lyricsExtra(getJson("/api/lyrics/$id/traduccion"))
suspend fun Api.lyricsPronunciation(id: String): LyricsExtra = lyricsExtra(getJson("/api/lyrics/$id/pronunciacion"))
/** ¿Hay con qué traducir? (el servidor lo dice junto con la letra). */
suspend fun Api.canTranslate(id: String): Boolean = runCatching { getJson("/api/lyrics/$id").optBoolean("canTranslate", true) }.getOrDefault(true)

// ---------- Fiesta ----------
private fun fiesta(s: String) = FiestaState.fromJson(JSONObject(s))
suspend fun Api.fiestas(): FiestaList = getJson("/api/fiesta").let { o ->
    FiestaList(o.optJSONObject("mine")?.let { FiestaState.fromJson(it) }, o.optJSONArray("open").objs().map { FiestaOpen(it.optString("code"), it.optString("hostName")) })
}
suspend fun Api.fiestaJoin(code: String): FiestaState = fiesta(request("/api/fiesta/$code/unirse", "POST", JSONObject()))
/** Espera hasta ~25 s a que cambie algo en la fiesta. */
suspend fun Api.fiestaWait(code: String, version: Int): FiestaState = FiestaState.fromJson(getJson("/api/fiesta/$code?v=$version"))
suspend fun Api.fiestaAdd(code: String, id: String): FiestaState = fiesta(request("/api/fiesta/$code/cola", "POST", JSONObject().put("id", id)))
suspend fun Api.fiestaRemove(code: String, index: Int): FiestaState = fiesta(request("/api/fiesta/$code/quitar", "POST", JSONObject().put("index", index)))
suspend fun Api.fiestaReact(code: String, emoji: String) { request("/api/fiesta/$code/reaccion", "POST", JSONObject().put("emoji", emoji)) }
suspend fun Api.fiestaLeave(code: String) { runCatching { request("/api/fiesta/$code/salir", "POST", JSONObject()) } }
/** Tomar o soltar el micrófono. Con [key] (la que dio al tomarlo) solo avisa que sigue cantando. */
suspend fun Api.fiestaMic(code: String, on: Boolean, key: String? = null): FiestaState =
    fiesta(request("/api/fiesta/$code/microfono", "POST", JSONObject().put("on", on).apply { if (key != null) put("key", key) }))
suspend fun Api.fiestaMicChunk(code: String, pcm: ByteArray) { postBytes("/api/fiesta/$code/mic", pcm) }

// Lo que hace la tele (Fire TV), que es la que abre la fiesta.
suspend fun Api.fiestaOpen(limit: Int = 3): FiestaState = fiesta(request("/api/fiesta", "POST", JSONObject().put("limit", limit)))
suspend fun Api.fiestaNext(code: String): FiestaState = fiesta(request("/api/fiesta/$code/control", "POST", JSONObject().put("next", true)))
suspend fun Api.fiestaDirect(code: String, d: FiestaDirect?): FiestaState = fiesta(request("/api/fiesta/$code/control", "POST",
    JSONObject().put("direct", if (d == null) JSONObject.NULL else JSONObject().put("hosts", org.json.JSONArray(d.hosts)).put("port", d.port))))
suspend fun Api.fiestaEnd(code: String) { request("/api/fiesta/$code", "DELETE") }
fun Api.fiestaQr(code: String): String = withToken("$baseUrl/api/fiesta/$code/qr.png")
/** La voz que mandó un celular por el servidor (16 kHz): el número del último pedacito y el audio. null = nada nuevo. */
suspend fun Api.fiestaMicRead(code: String, after: Int): Pair<Int, ByteArray>? = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
    val conn = java.net.URL("$baseUrl/api/fiesta/$code/mic?despues=$after").openConnection() as java.net.HttpURLConnection
    try {
        conn.connectTimeout = 5000; conn.readTimeout = 10000
        authHeader?.let { conn.setRequestProperty("Authorization", it) }
        when (conn.responseCode) {
            200 -> (conn.getHeaderField("X-Seq")?.toIntOrNull() ?: after) to conn.inputStream.use { it.readBytes() }
            204 -> null
            else -> throw Exception("El servidor respondió ${conn.responseCode}")
        }
    } finally { conn.disconnect() }
}
