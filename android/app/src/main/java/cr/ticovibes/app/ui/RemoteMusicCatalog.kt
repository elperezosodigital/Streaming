package cr.ticovibes.app.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.saveable.rememberSaveable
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.data.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.json.JSONObject

/** Una sola página de resultados; cambiar búsqueda, identidad o grupo descarta el cursor anterior. */
@Composable
internal fun RemoteMusicPage(api: Api, nav: Nav, view: String, query: String = "", group: String? = null,
                             mine: Boolean = false, atmos: Boolean = false, sort: String? = null, genre: String? = null, asList: Boolean = false, onLegacy: (() -> Unit)? = null) {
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
    if (view == "albums" && !asList) {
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
                MusicGroupRow(row, view == "artists", api, nav)
            }
        }
        item { controls() }
    }
}

/** Fila de un artista (carátula redonda) o de un álbum que contestó el servidor. */
@Composable
private fun MusicGroupRow(row: JSONObject, artist: Boolean, api: Api, nav: Nav) {
    val id = row.getString("id")
    val title = row.optString(if (artist) "name" else "title")
    Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { if (artist) nav.openArtist(id) else nav.openAlbum(id) }
        .padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Poster(title, row.optString("coverId").ifBlank { null }?.let { api.absolute("/art/$it") }, api,
            Modifier.size(56.dp).clip(if (artist) CircleShape else RoundedCornerShape(6.dp)), if (artist) Icons.Filled.Person else Icons.Filled.Album)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(if (artist) "Artista" else row.optString("artist"), style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
        }
        if (artist) Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2)
    }
}

private class TopHits(val artists: List<JSONObject>, val albums: List<JSONObject>, val songs: List<MediaItem>)

/** «Mejores resultados»: los primeros artistas, álbumes, canciones y playlists. Igual que el iPhone (RemoteMusicSearchResults). */
@Composable
private fun RemoteTopHits(library: Library, api: Api, nav: Nav, query: String, mine: Boolean, playlists: List<Playlist>, onLegacy: () -> Unit) {
    var retry by remember { mutableIntStateOf(0) }
    var hits by remember(api.baseUrl, api.authHeader, query, mine) { mutableStateOf<TopHits?>(null) }
    var failure by remember(api.baseUrl, api.authHeader, query, mine) { mutableStateOf<String?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader, query, mine, retry) {
        failure = null
        delay(250)
        try {
            hits = coroutineScope {
                val (ar, al, so) = listOf("artists", "albums", "music").map { v -> async { api.catalogPage(v, limit = 6, q = query, mine = mine) } }.awaitAll()
                TopHits(ar.rows, al.rows, so.rows.map { MediaItem.fromJson(it) })
            }
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            if (e is LegacyCatalogException || e is NotFoundException || (e is ApiHttpException && e.status == 400)) onLegacy()
            else failure = e.message ?: "No se pudo consultar el catálogo"
        }
    }
    val h = hits
    if (failure != null) {
        Column(Modifier.padding(12.dp)) { Text(failure.orEmpty()); TvButton("Reintentar", Icons.Filled.Refresh) { retry++ } }
        return
    }
    if (h == null) { Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }; return }
    if (h.artists.isEmpty() && h.albums.isEmpty() && h.songs.isEmpty() && playlists.isEmpty()) {
        Text("Nada coincide con “${query.trim()}”.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        if (h.artists.isNotEmpty()) item { SectionTitle("Artistas") }
        h.artists.forEach { a -> item(key = "ar" + a.getString("id")) { MusicGroupRow(a, true, api, nav) } }
        if (h.albums.isNotEmpty()) item { SectionTitle("Álbumes") }
        h.albums.forEach { a -> item(key = "al" + a.getString("id")) { MusicGroupRow(a, false, api, nav) } }
        if (h.songs.isNotEmpty()) item { SectionTitle("Canciones") }
        h.songs.forEach { t -> item(key = "so" + t.id) { SearchHitRow(SearchHit.Song(t), false, h.songs, library, api, nav) } }
        if (playlists.isNotEmpty()) item { SectionTitle("Playlists") }
        playlists.take(6).forEach { p -> item(key = "pl" + p.id) { SearchHitRow(SearchHit.Pl(p), false, emptyList(), library, api, nav) } }
    }
}

@Composable
internal fun RemoteMusicSearch(library: Library, api: Api, nav: Nav, query: String, startMine: Boolean, onLegacy: () -> Unit) {
    var kind by rememberSaveable { mutableStateOf(SearchKind.Top) }
    var mine by rememberSaveable(startMine) { mutableStateOf(startMine) }
    val pls = cr.ticovibes.app.MyMusic.playlists + cr.ticovibes.app.MyMusic.shared
    val found = remember(pls, query) { plainText(query.trim()).let { n -> pls.distinctBy { it.id }.filter { plainText(it.name).contains(n) } } }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.padding(horizontal = 6.dp, vertical = 4.dp)) {
            UnderlineTab("TicoVibes", !mine) { mine = false }
            UnderlineTab("Mi biblioteca", mine) { mine = true }
        }
        SearchKindRow(SearchKind.entries, kind) { kind = it }
        when (kind) {
            SearchKind.Top -> RemoteTopHits(library, api, nav, query, mine, found, onLegacy)
            SearchKind.Artistas -> RemoteMusicPage(api, nav, "artists", query, mine = mine, onLegacy = onLegacy)
            SearchKind.Albumes -> RemoteMusicPage(api, nav, "albums", query, mine = mine, asList = true, onLegacy = onLegacy)
            SearchKind.Canciones -> RemoteMusicPage(api, nav, "music", query, mine = mine, onLegacy = onLegacy)
            SearchKind.Playlists ->
                if (found.isEmpty()) Text("No hay resultados", Modifier.padding(16.dp))
                else LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
                    itemsIndexed(found, key = { _, p -> p.id }) { _, p -> SearchHitRow(SearchHit.Pl(p), false, emptyList(), library, api, nav) }
                }
        }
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
