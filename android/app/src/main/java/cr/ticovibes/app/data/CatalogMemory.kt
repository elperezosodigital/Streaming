package cr.ticovibes.app.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import org.json.JSONArray
import org.json.JSONObject

/**
 * Lo que se ha pedido por id en esta sesión. Con el arranque liviano la biblioteca solo trae el Inicio; lo demás
 * llega cuando una pantalla o una acción lo necesita y queda aquí, con tope. Igual que en el iPhone (CatalogMemory).
 * Pertenece a una copia de la biblioteca: al cambiar de persona, servidor o ruta se empieza otra.
 */
class CatalogMemory(limit: Int = 3000, showLimit: Int = 12) {
    private val limit = limit.coerceAtLeast(1)
    private val showLimit = showLimit.coerceAtLeast(1)
    // accessOrder: lo que no se usa queda primero y es lo que se suelta.
    private val rows = LinkedHashMap<String, MediaItem>(64, 0.75f, true)
    private val mains = HashMap<String, String>() // id de otra versión -> título principal
    private val infos = LinkedHashMap<String, Show>(16, 0.75f, true)
    private val full = LinkedHashMap<String, Show>(16, 0.75f, true)
    private val absent = HashSet<String>()

    /** Sube con cada cambio; leerlo en una pantalla la vuelve a dibujar cuando llega lo que faltaba. */
    var revision by mutableIntStateOf(0)
        private set

    val count: Int get() = synchronized(rows) { rows.size }

    fun item(id: String): MediaItem? { revision; return synchronized(rows) { rows[mains[id] ?: id] ?: rows[id] } }
    /** La serie con episodios si ya se cargó; si no, su resumen. */
    fun show(id: String): Show? { revision; return synchronized(rows) { full[id] ?: infos[id] } }
    /** true si ya se sabe qué hay detrás de ese id, aunque sea «nada». */
    fun isSettled(id: String): Boolean = item(id) != null || show(id) != null || synchronized(rows) { id in absent }

    fun remember(items: List<MediaItem>, shows: List<Show> = emptyList(), requested: Collection<String> = emptyList()) {
        synchronized(rows) {
            for (item in items) {
                rows[item.id] = item
                for (v in item.versions) if (v.id != item.id) mains[v.id] = item.id
            }
            if (rows.size > limit) {
                // Se sueltan las más viejas de una vez (un décimo), no una por una.
                trim(rows, (limit - limit / 10).coerceAtLeast(1))
                mains.values.retainAll(rows.keys)
            }
            for (s in shows) infos[s.id] = s
            trim(infos, limit)
            val known = { id: String -> rows.containsKey(id) || mains.containsKey(id) || infos.containsKey(id) }
            if (absent.size > limit) absent.clear()
            // Un id pedido que no vino no existe (o esta persona no lo puede ver): no se pregunta en cada pantalla.
            val arrived = items.flatMapTo(HashSet()) { i -> i.versions.map { it.id } + i.id }
            requested.filterTo(absent) { it !in arrived && !known(it) }
        }
        revision++
    }

    /** Una serie con todos sus episodios (para el siguiente episodio y las descargas inteligentes). */
    fun remember(show: Show) {
        synchronized(rows) { full[show.id] = show; trim(full, showLimit) }
        remember(show.episodes)
    }

    private fun trim(map: LinkedHashMap<String, *>, size: Int) {
        val it = map.entries.iterator()
        while (map.size > size && it.hasNext()) { it.next(); it.remove() }
    }
}

private val CATALOG_ID = Regex("[A-Za-z0-9_-]{1,80}")

/** Ids que esta biblioteca todavía no conoce. Vacío si la biblioteca vino completa o es la de descargas. */
fun Library.unresolved(ids: Collection<String>): List<String> {
    val m = memory ?: return emptyList()
    return ids.distinct().filter { CATALOG_ID.matches(it) && byId(it) == null && show(it) == null && !m.isSettled(it) }
}

/** Títulos, canciones y resúmenes de series por id. */
suspend fun Api.catalogRecords(ids: Collection<String>): Pair<List<MediaItem>, List<Show>> {
    val items = mutableListOf<MediaItem>()
    val shows = mutableListOf<Show>()
    for (batch in ids.distinct().chunked(60)) {
        val body = getJson("/api/library?view=details&ids=" + batch.joinToString(","))
        if (!body.has("rows") && body.has("items")) throw LegacyCatalogException()
        val found = parseCatalogDetails(batch, body.getJSONArray("rows"))
        items += found.first
        shows += found.second
    }
    return items to shows
}

/** Cada fila tiene que responder a algo pedido: por su id o por el de otra versión del mismo título. */
internal fun parseCatalogDetails(batch: List<String>, rows: JSONArray): Pair<List<MediaItem>, List<Show>> {
    require(rows.length() <= batch.size) { "Respuesta inválida del catálogo" }
    val asked = batch.toSet()
    val seen = mutableSetOf<String>()
    val items = mutableListOf<MediaItem>()
    val shows = mutableListOf<Show>()
    for (i in 0 until rows.length()) {
        val row = rows.getJSONObject(i)
        val id = row.getString("id")
        if (!row.has("kind")) {
            require(id in asked && seen.add(id)) { "Respuesta inválida del catálogo" }
            shows += Show.fromJson(id, row)
        } else {
            val item = MediaItem.fromJson(row)
            require((id in asked || item.versions.any { it.id in asked }) && seen.add(id)) { "Respuesta inválida del catálogo" }
            items += item
        }
    }
    return items to shows
}

/** Trae lo que falte de esos ids. series: también el resumen de la serie de cada episodio. */
suspend fun Api.resolve(lib: Library?, ids: Collection<String>, series: Boolean = false) {
    val memory = lib?.memory ?: return
    suspend fun fetch(wanted: Collection<String>) {
        val missing = lib.unresolved(wanted)
        if (missing.isEmpty()) return
        val (items, shows) = catalogRecords(missing)
        memory.remember(items, shows, missing)
    }
    fetch(ids)
    if (series) fetch(ids.mapNotNull { lib.byId(it)?.seriesKey })
}

/** Las canciones de una lista de ids, en su orden y con sus repetidas (sin las que ya no existen). */
suspend fun Api.songs(lib: Library?, ids: List<String>): List<MediaItem> {
    if (lib == null) return emptyList()
    val missing = lib.unresolved(ids)
    val fresh = if (missing.isEmpty()) emptyList() else catalogRecords(missing).also { lib.memory?.remember(it.first, it.second, missing) }.first
    // De lo recién llegado y no de la memoria: una lista más larga que su tope no pierde canciones.
    val byId = fresh.associateBy { it.id }
    return ids.mapNotNull { byId[it] ?: lib.byId(it) }.filter { it.isAudio }
}

/** Un solo título por id, pedido si hace falta. null = no existe o esta persona no lo puede ver. */
suspend fun Api.item(lib: Library?, id: String): MediaItem? {
    lib?.byId(id)?.let { return it }
    if (lib != null && lib.memory == null) return null
    val item = catalogDetails(listOf(id)).firstOrNull() ?: return null
    lib?.memory?.remember(listOf(item))
    return item
}

/** La serie con sus episodios; los pide si solo se tiene el resumen. */
suspend fun Api.loadShow(lib: Library?, id: String): Show? {
    lib?.show(id)?.takeIf { it.episodes.isNotEmpty() }?.let { return it }
    if (lib != null && lib.memory == null) return lib.show(id)
    val show = catalogDetail(id, true).series[id]?.takeIf { it.episodes.isNotEmpty() } ?: return null
    lib?.memory?.remember(show)
    return show
}

/** Arranque liviano; la biblioteca entera solo si el servidor es anterior a las consultas de catálogo. */
suspend fun Api.startLibrary(): Library = try { catalogHome().library } catch (e: Exception) {
    if (e is LegacyCatalogException || e is NotFoundException || (e is ApiHttpException && e.status == 400)) library() else throw e
}

/** Todas las canciones de una vista paginada, hasta el tope pedido. */
suspend fun Api.catalogSongs(view: String, max: Int = Int.MAX_VALUE, id: String? = null, q: String? = null, sort: String? = null,
                             mine: Boolean = false, atmos: Boolean = false): List<MediaItem> {
    val out = mutableListOf<MediaItem>()
    val seen = mutableSetOf<String>()
    var offset = 0
    var snapshot: String? = null
    while (true) {
        val p = catalogPage(view, offset, snapshot, id, 120, q = q, sort = sort, mine = mine, atmos = atmos)
        for (row in p.rows) {
            val item = MediaItem.fromJson(row)
            require(item.isAudio && seen.add(item.id)) { "Respuesta inválida del catálogo" }
            out += item
        }
        offset = p.nextOffset?.takeIf { out.size < max } ?: return if (out.size > max) out.take(max) else out
        snapshot = p.snapshot
    }
}

/** Id del artista que se llama exactamente así (las pantallas y los fijados antiguos abren por nombre). */
suspend fun Api.catalogArtistId(name: String): String? =
    catalogPage("artists", limit = 120, q = name).rows.firstOrNull { it.optString("name").equals(name, ignoreCase = true) }?.getString("id")
