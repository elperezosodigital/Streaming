package cr.ticovibes.app.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.data.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive

/** Una sola página de resultados; cambiar búsqueda, identidad o grupo descarta el cursor anterior. */
@Composable
internal fun RemoteMusicPage(api: Api, nav: Nav, view: String, query: String = "", group: String? = null,
                             mine: Boolean = false, atmos: Boolean = false, sort: String? = null, genre: String? = null, onLegacy: (() -> Unit)? = null) {
    var offset by remember(api.baseUrl, api.authHeader, view, query, group, mine, atmos, sort) { mutableIntStateOf(0) }
    var snapshot by remember(api.baseUrl, api.authHeader, view, query, group, mine, atmos, sort) { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var page by remember(api.baseUrl, api.authHeader, view, query, group, mine, atmos, sort) { mutableStateOf<CatalogPage?>(null) }
    var failure by remember(api.baseUrl, api.authHeader, view, query, group, mine, atmos, sort) { mutableStateOf<String?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader, view, query, group, mine, atmos, offset, retry) {
        page = null; failure = null
        if (query.isNotBlank()) delay(250)
        try {
            val result = api.catalogPage(view, offset, snapshot, group, q = query, sort = sort, mine = mine, atmos = atmos, genre = genre)
            currentCoroutineContext().ensureActive()
            snapshot = result.snapshot
            page = result
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            if (onLegacy != null && (e is LegacyCatalogException || e is NotFoundException ||
                        (e is ApiHttpException && e.status == 400))) onLegacy()
            else if (e is ApiHttpException && e.status == 409 && offset != 0) {
                offset = 0; snapshot = null; retry++
            } else failure = e.message ?: "No se pudo consultar el catálogo"
        }
    }
    val p = page
    if (failure != null) {
        Column(Modifier.padding(12.dp)) {
            Text(failure.orEmpty())
            TvButton("Reintentar", Icons.Filled.Refresh) { offset = 0; snapshot = null; retry++ }
        }
        return
    }
    if (p == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        return
    }
    val controls: @Composable () -> Unit = {
        if (p.total > 60) Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween) {
            if (offset > 0) TvButton("Anterior", Icons.Filled.ArrowBack, false) { page = null; offset -= 60 }
            Text("${offset + 1}–${offset + p.rows.size} de ${p.total}")
            p.nextOffset?.let { next -> TvButton("Siguiente", Icons.Filled.ArrowForward, false) { page = null; offset = next } }
        }
    }
    if (view == "albums") {
        LazyVerticalGrid(GridCells.Adaptive(160.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 100.dp)) {
            if (p.total == 0) item(span = { GridItemSpan(maxLineSpan) }) { Text("No hay álbumes", Modifier.padding(16.dp)) }
            items(p.rows, key = { it.getString("id") }) { row ->
                MediaCard(row.getString("title"), row.optString("artist"), api.absolute("/art/" + row.getString("coverId")), api,
                    width = 180.dp, icon = Icons.Filled.Album, aspect = 1f) { nav.openAlbum(row.getString("id")) }
            }
            item(span = { GridItemSpan(maxLineSpan) }) { controls() }
        }
        return
    }
    val songs = remember(p, view) { if (view == "music") p.rows.map { MediaItem.fromJson(it) } else emptyList() }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 100.dp)) {
        if (p.total == 0) item { Text("No hay resultados", Modifier.padding(16.dp)) }
        itemsIndexed(p.rows, key = { _, row -> row.getString("id") }) { index, row ->
            if (view == "music") {
                SongRow(songs[index], api, leadingArt = true, number = null, nav = nav) { nav.play(songs, index, false) }
            } else {
                val id = row.getString("id")
                val title = row.optString(if (view == "artists") "name" else "title")
                val subtitle = if (view == "artists") "${row.optInt("albumCount")} álbumes" else row.optString("artist")
                Column(Modifier.padding(horizontal = 8.dp, vertical = 4.dp)) {
                    TvButton(title, if (view == "artists") Icons.Filled.Person else Icons.Filled.Album, false,
                        Modifier.fillMaxWidth()) { if (view == "artists") nav.openArtist(id) else nav.openAlbum(id) }
                    Text(subtitle, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 12.dp))
                }
            }
        }
        item { controls() }
    }
}

@Composable
internal fun RemoteMusicSearch(library: Library, api: Api, nav: Nav, query: String, startMine: Boolean, onLegacy: () -> Unit) {
    var view by remember { mutableStateOf("albums") }
    var mine by remember(startMine) { mutableStateOf(startMine) }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            FilterChip(!mine, { mine = false }, label = { Text("TicoVibes") })
            FilterChip(mine, { mine = true }, label = { Text("Mi biblioteca") })
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            listOf("albums" to "Álbumes", "artists" to "Artistas", "music" to "Canciones").forEach { (key, name) ->
                FilterChip(view == key, { view = key }, label = { Text(name) })
            }
        }
        // Las playlists están en el aparato: las que coinciden por nombre salen arriba.
        val n = plainText(query.trim())
        (cr.ticovibes.app.MyMusic.playlists + cr.ticovibes.app.MyMusic.shared).distinctBy { it.id }
            .filter { plainText(it.name).contains(n) }.take(3)
            .forEach { p -> SearchHitRow(SearchHit.Pl(p), true, emptyList(), library, api, nav) }
        RemoteMusicPage(api, nav, view, query, mine = mine, onLegacy = onLegacy)
    }
}

@Composable
fun RemoteAlbumScreen(id: String, api: Api, isTv: Boolean, nav: Nav,
                      mySongs: Set<String>, onMyMusic: (List<String>, List<String>) -> Unit) {
    var tracks by remember(api.baseUrl, api.authHeader, id) { mutableStateOf<List<MediaItem>?>(null) }
    var error by remember(api.baseUrl, api.authHeader, id) { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(api.baseUrl, api.authHeader, id, retry) {
        error = null
        try {
            val result = api.catalogTracks(id)
            currentCoroutineContext().ensureActive()
            if (result.isEmpty()) error = "Este álbum ya no está disponible" else tracks = result
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { error = e.message ?: "No se pudo abrir el álbum" }
    }
    val songs = tracks
    when {
        error != null -> Column(Modifier.padding(16.dp)) {
            Text(error.orEmpty())
            TvButton("Reintentar", Icons.Filled.Refresh) { retry++ }
        }
        songs == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        else -> AlbumScreen(songs.first().folder, songs, api, isTv, nav, mySongs, onMyMusic)
    }
}

@Composable
fun RemoteArtistScreen(id: String, api: Api, nav: Nav) {
    RemoteMusicPage(api, nav, "albums", group = id)
}
