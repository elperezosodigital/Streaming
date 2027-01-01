package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.MyMusic
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.catalogDetails
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

// «Para ti»: mezclas que arma el servidor para cada persona (como Discover Weekly o los Mix diarios),
// igual que en el iPhone: Mezcla diaria por género, Descubrimiento semanal, En repetición, Olvidadas y Lo nuevo.

/** Portada: 4 carátulas con el nombre encima. */
@Composable
fun MixCover(m: Api.Mix, library: Library, api: Api, size: Dp) {
    val ids = remember(m) { m.cover.ifEmpty { m.songs }.take(12) }
    ResolveIds(api, library, ids)
    val covers = remember(ids, library, library.revision) { ids.mapNotNull { library.byId(it) }.distinctBy { it.album ?: it.folder }.take(4) }
    Box(Modifier.size(size).clip(RoundedCornerShape(8.dp))) {
        if (covers.size >= 4) Column(Modifier.fillMaxSize()) {
            for (row in covers.chunked(2)) Row(Modifier.weight(1f)) {
                for (t in row) Poster(t.album ?: t.folder, api.posterUrl(t), api, Modifier.weight(1f).fillMaxHeight(), Icons.Filled.MusicNote)
            }
        } else if (covers.isNotEmpty()) Poster(m.name, api.posterUrl(covers[0]), api, Modifier.fillMaxSize(), Icons.Filled.MusicNote)
        else Box(Modifier.fillMaxSize().background(CR.AzulPanel))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, CR.Rojo.copy(alpha = 0.85f)))))
        Text(m.name, fontWeight = FontWeight.Bold, color = Color.White, maxLines = 2, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.align(Alignment.BottomStart).padding(10.dp))
    }
}

/** Fila «Para ti» de Explorar / Música. */
@Composable
fun MixesRow(mixes: List<Api.Mix>, library: Library, api: Api, onOpen: (Api.Mix) -> Unit) {
    if (mixes.isEmpty()) return
    Column {
        SectionTitle("Para ti")
        LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
            items(mixes, key = { "mix" + it.id }) { m ->
                Column(Modifier.padding(6.dp).width(150.dp).tvFocusable(RoundedCornerShape(8.dp)) { onOpen(m) }) {
                    MixCover(m, library, api, 150.dp)
                    Spacer(Modifier.height(4.dp))
                    Text(m.subtitle ?: "", style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 2)
                }
            }
        }
    }
}

/** Una mezcla: Reproducir, Aleatorio y Guardar como playlist. */
@Composable
fun MixScreen(m: Api.Mix, library: Library, api: Api, nav: Nav, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var resolved by remember(api.baseUrl, api.authHeader, m.id, m.songs) { mutableStateOf<List<MediaItem>?>(null) }
    var resolveError by remember(api.baseUrl, api.authHeader, m.id, m.songs) { mutableStateOf<String?>(null) }
    var retry by remember(api.baseUrl, api.authHeader, m.id) { mutableIntStateOf(0) }
    LaunchedEffect(api.baseUrl, api.authHeader, m.id, m.songs, library.catalogOnly, retry) {
        if (!library.catalogOnly) return@LaunchedEffect
        resolved = null
        resolveError = null
        try {
            val rows = api.catalogDetails(m.songs)
            currentCoroutineContext().ensureActive()
            resolved = rows.filter { it.isAudio }
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            resolveError = e.message ?: "No se pudo abrir la mezcla"
        }
    }
    if (library.catalogOnly && (resolveError != null || resolved == null)) {
        Column(Modifier.padding(16.dp)) {
            TvButton("Atrás", null, primary = false, onClick = onBack)
            if (resolveError != null) {
                Text(resolveError.orEmpty())
                TvButton("Reintentar", Icons.Filled.Refresh) { retry++ }
            } else CircularProgressIndicator()
        }
        return
    }
    val songs = if (library.catalogOnly) resolved.orEmpty()
        else remember(m, library) { m.songs.mapNotNull { library.byId(it) }.filter { it.isAudio } }
    val displayLibrary = remember(library, songs) {
        if (library.catalogOnly) library.copy(items = library.items + songs) else library
    }
    var saved by remember(m.id) { mutableStateOf(false) }
    val totalMin = songs.sumOf { it.durationSec } / 60
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 18.dp).widthIn(max = 900.dp), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            Row(Modifier.padding(top = 8.dp)) { TvButton("Atrás", null, primary = false, onClick = onBack) }
            Column(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                MixCover(m, displayLibrary, api, 220.dp)
                Spacer(Modifier.height(12.dp))
                Text("Para ti", color = CR.Rojo, style = MaterialTheme.typography.bodySmall)
                Text(m.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                Text(listOfNotNull(m.subtitle, songCount(songs.size), totalMin.takeIf { it > 0 }?.let { if (it >= 60) "${it / 60} h ${it % 60} min" else "$it min" })
                    .joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = CR.Texto2, textAlign = TextAlign.Center)
                Spacer(Modifier.height(14.dp))
                if (songs.isEmpty()) {
                    Text("Esta mezcla ya cambió. Vuelva a Música para ver las de hoy.", color = CR.Texto2, textAlign = TextAlign.Center)
                } else {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        TvButton("Reproducir", Icons.Filled.PlayArrow, primary = false, modifier = Modifier.weight(1f)) { nav.play(songs, 0, false) }
                        TvButton("Aleatorio", Icons.Filled.Shuffle, primary = false, modifier = Modifier.weight(1f)) { nav.play(songs.shuffled(), 0, false) }
                    }
                    Spacer(Modifier.height(10.dp))
                    TvButton(if (saved) "Guardada en Playlists" else "Guardar como playlist", if (saved) Icons.Filled.Check else Icons.Filled.Add,
                        primary = false, modifier = Modifier.fillMaxWidth()) {
                        if (!saved) scope.launch { saved = MyMusic.createPlaylist(api, m.name, songs.map { it.id }) != null }
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
        }
        itemsIndexed(songs, key = { _, it -> it.id }) { i, t ->
            SongRow(t, api, leadingArt = true, number = null, nav = nav) { nav.play(songs, i, false) }
        }
    }
}
