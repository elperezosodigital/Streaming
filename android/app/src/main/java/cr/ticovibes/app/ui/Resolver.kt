package cr.ticovibes.app.ui

import android.content.Context
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.Show
import cr.ticovibes.app.data.catalogPage
import cr.ticovibes.app.data.loadShow
import cr.ticovibes.app.data.resolve
import cr.ticovibes.app.data.songs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Con el arranque liviano la biblioteca solo trae el Inicio: las pantallas piden por id lo que muestran y los
// botones piden lo que van a tocar. Igual que en el iPhone (.resolves y AppModel.withSongs).

/** Trae lo que falte de estos ids mientras la pantalla esté abierta; sin conexión lo intenta otras dos veces. */
@Composable
fun ResolveIds(api: Api, lib: Library?, ids: List<String>, series: Boolean = false) {
    val memory = lib?.memory ?: return
    LaunchedEffect(api.baseUrl, api.authHeader, memory, ids, series) {
        for (wait in longArrayOf(0, 3_000, 15_000)) {
            delay(wait)
            try { api.resolve(lib, ids, series); return@LaunchedEffect }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { }
        }
    }
}

/** Corre una acción que pide datos; si no se puede, lo dice. */
fun CoroutineScope.launchOrSay(ctx: Context, block: suspend () -> Unit) = launch {
    try { block() }
    catch (e: CancellationException) { throw e }
    catch (e: Exception) { Toast.makeText(ctx, e.message ?: "No se pudo conectar con el servidor", Toast.LENGTH_LONG).show() }
}

/** Una respuesta que llega después de cambiar de persona, servidor o ruta ya no se usa. */
fun sameSession(ctx: Context, api: Api): Boolean = Prefs(ctx).api().let { it.baseUrl == api.baseUrl && it.authHeader == api.authHeader }

/** Para los botones que usan una lista de ids: trae lo que falte y entrega las canciones en orden. */
@Composable
fun rememberWithSongs(api: Api, lib: Library?): (List<String>, (List<MediaItem>) -> Unit) -> Unit {
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    return remember(api.baseUrl, api.authHeader, lib, scope) {
        { ids, use -> scope.launchOrSay(ctx) { api.songs(lib, ids).let { if (it.isNotEmpty() && sameSession(ctx, api)) use(it) } } }
    }
}

/** La cola de un título (la serie entera si es un episodio), pidiendo la serie si solo se tiene el resumen. */
suspend fun loadQueue(api: Api, lib: Library?, item: MediaItem): List<MediaItem> {
    if (lib == null) return listOf(item)
    val key = item.seriesKey
    if (!item.isEpisode || key == null) return queueFor(lib, item)
    return api.loadShow(lib, key)?.episodes?.takeIf { eps -> eps.any { it.id == item.id } } ?: queueFor(lib, item)
}

/** Reproduce lo que toca de un título; si de la serie solo está el resumen, primero trae los episodios. */
@Composable
internal fun rememberPlayTitle(api: Api, lib: Library?, prefs: Prefs, nav: Nav): (Title) -> Unit {
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    return { t ->
        if (t.show?.episodes?.isEmpty() != true) playTarget(t, prefs).let { nav.play(it.first, it.second, true) }
        else scope.launchOrSay(ctx) {
            val show = api.loadShow(lib, t.show.id)
            if (!sameSession(ctx, api)) return@launchOrSay
            if (show == null || show.episodes.isEmpty()) t.open(nav)
            else playTarget(Title(null, show), prefs).let { nav.play(it.first, it.second, true) }
        }
    }
}

/** «m:<id>» o «s:<id>» (Mi lista, filas del servidor) -> título, aunque no esté en la muestra de Inicio. */
internal fun Library.title(key: String): Title? {
    val id = key.drop(2)
    return if (key.startsWith("s:")) show(id)?.let { Title(null, it, it.episodeCount, it.seasonCount) }
        else byId(id)?.takeIf { it.isVideo && !it.isEpisode }?.let { Title(it, null) }
}

/** El título de un archivo: la película, o la serie si es un episodio. */
internal fun Library.titleOfItem(id: String): Title? {
    val item = byId(id) ?: return null
    return title(if (item.isEpisode) "s:" + item.seriesKey else "m:" + item.id)
}

/** Lo que muestran las filas de Inicio y llega solo como id. */
internal fun homeIds(lib: Library, prefs: Prefs, myList: List<String>, rows: List<Api.HomeRow>?, explore: Api.Explore?): List<String> =
    (prefs.continueWatching().take(40) + myList.take(60).map { it.drop(2) } +
        rows.orEmpty().filter { it.kind == "titulos" }.flatMap { it.ids } +
        Descubrir.recs.flatMap { r -> r.titles.take(20).map { it.second } } +
        explore?.topVideo.orEmpty() + explore?.watching.orEmpty().map { it.id } + lib.leaving.map { it.id }).distinct()

/** Una fila de género: con el arranque liviano se consulta al servidor; si no, sale de la biblioteca. */
@Composable
internal fun rememberGenreTitles(api: Api, lib: Library, all: List<Title>, genre: String, which: Boolean?, tick: Int): List<Title> {
    var remote by remember(api.baseUrl, api.authHeader, genre, which) { mutableStateOf<List<Title>>(emptyList()) }
    LaunchedEffect(api.baseUrl, api.authHeader, lib.memory, genre, which, tick) {
        if (!lib.catalogOnly) return@LaunchedEffect
        try {
            val movies = if (which == true) emptyList() else api.catalogPage("movies", limit = 20, sort = "recent", genre = genre).rows
                .map { Title(MediaItem.fromJson(it), null) }
            val shows = if (which == false) emptyList() else api.catalogPage("shows", limit = 20, sort = "recent", genre = genre).rows
                .map { summaryTitle(it) }
            remote = (movies + shows).sortedByDescending { it.added }.take(20)
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { } // la fila conserva lo que tenía
    }
    return if (lib.catalogOnly) remote else remember(all, genre) { all.filter { genre in it.genres } }
}

internal fun summaryTitle(row: org.json.JSONObject): Title =
    Show.fromJson(row.getString("id"), row).let { Title(null, it, it.episodeCount, it.seasonCount) }

/** Canciones del catálogo que coinciden con lo escrito (solo con el arranque liviano; si no, busca cada pantalla). */
@Composable
internal fun rememberSongHits(api: Api, lib: Library?, query: String, limit: Int): List<MediaItem> {
    val q = query.trim()
    var hits by remember(api.baseUrl, api.authHeader) { mutableStateOf<List<MediaItem>>(emptyList()) }
    LaunchedEffect(api.baseUrl, api.authHeader, lib?.memory, q) {
        if (q.length < 2 || lib?.catalogOnly != true) { hits = emptyList(); return@LaunchedEffect }
        delay(300)
        try { hits = api.catalogPage("music", limit = limit, q = q).rows.map { MediaItem.fromJson(it) }.also { lib.memory?.remember(it) } }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { hits = emptyList() }
    }
    return hits
}
