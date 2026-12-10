package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Album
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Shuffle
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs

/**
 * Explorar: invita a salir de la rutina. Lo nuevo, lo que escucha la familia, lo más escuchado y
 * visto en la casa, lo que ven los demás y géneros por descubrir (el servidor manda solo ids).
 */
@Composable
fun ExploreTab(library: Library, videoLib: Library, api: Api, prefs: Prefs, nav: Nav, mySongs: Set<String>) {
    var data by remember { mutableStateOf<Api.Explore?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(api.baseUrl, api.authHeader) {
        runCatching { api.explore() }.onSuccess { data = it; failed = false }.onFailure { failed = true }
    }
    val folderOf = remember(library) { library.music.associate { it.id to it.folder } }
    fun albumsOf(ids: List<String>): List<String> = ids.mapNotNull { folderOf[it] }.distinct().filter { library.albums.containsKey(it) }
    // Sorpréndeme: la mezcla la arma el servidor (no está en su biblioteca, parecida a lo que escucha, varios artistas).
    val surprise = remember(data, library, mySongs) {
        data?.surprise.orEmpty().mapNotNull { library.byId(it) }.filter { it.isAudio && !mySongs.contains(it.id) }
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            val year = java.util.Calendar.getInstance().get(java.util.Calendar.YEAR)
            Row(Modifier.fillMaxWidth().padding(6.dp).tvFocusable(RoundedCornerShape(12.dp), grow = 1.02f) { nav.openResumen() }
                .background(CR.AzulPanel, RoundedCornerShape(12.dp)).padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.AutoAwesome, null, tint = CR.Rojo, modifier = Modifier.size(32.dp))
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f)) {
                    Text("Tu $year en TicoVibes", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Text("Tus canciones, artistas y momentos del año", color = CR.Texto2)
                }
            }
        }
        if (surprise.isNotEmpty()) {
            item {
                val artists = surprise.map { it.artistName() }.distinct()
                Row(Modifier.fillMaxWidth().padding(6.dp).background(Brush.horizontalGradient(listOf(CR.AzulPanel, CR.Rojo.copy(alpha = 0.35f))), RoundedCornerShape(12.dp))
                    .padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Sal de tu rutina", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                        Text("Música nueva para usted", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Text("Lo que no está en su biblioteca, parecido a lo que escucha: " + artists.take(3).joinToString(", ") + (if (artists.size > 3) " y más" else ""),
                            color = CR.Texto2, maxLines = 2)
                    }
                    TvButton("Sorpréndeme", Icons.Filled.Shuffle) { nav.play(surprise, 0, false) }
                }
            }
        }
        val d = data
        if (d == null) {
            item {
                Box(Modifier.fillMaxWidth().padding(32.dp), Alignment.Center) {
                    if (failed) Text("No se pudo cargar Explorar.", color = CR.Texto2) else CircularProgressIndicator(color = CR.Dorado)
                }
            }
            return@LazyColumn
        }
        // Lo nuevo: álbumes y videos más recientes.
        val newest = d.newest.mapNotNull { id -> library.byId(id) ?: videoLib.byId(id) }
        val newAlbums = albumsOf(newest.filter { it.isAudio }.map { it.id })
        val newVideos = newest.filter { it.isVideo }.distinctBy { it.seriesKey ?: it.id }
        if (newAlbums.isNotEmpty() || newVideos.isNotEmpty()) item {
            SectionTitle("Lo nuevo en TicoVibes")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(newAlbums.take(20), key = { "na$it" }) { f -> AlbumCard(f, library, api, nav) }
                items(newVideos.take(20), key = { "nv" + it.id }) { v -> VideoCard(v, null, api, nav) }
            }
        }
        d.family.forEach { f ->
            val albums = albumsOf(f.songs)
            if (albums.isNotEmpty()) item {
                SectionTitle("Lo que escucha ${f.name}")
                LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) { items(albums.take(20), key = { "f${f.name}$it" }) { a -> AlbumCard(a, library, api, nav) } }
            }
        }
        val top = albumsOf(d.topMusic)
        if (top.isNotEmpty()) item {
            SectionTitle("Lo más escuchado en la casa")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) { items(top, key = { "t$it" }) { a -> AlbumCard(a, library, api, nav) } }
        }
        val topVideo = d.topVideo.mapNotNull { videoLib.byId(it) }.distinctBy { it.seriesKey ?: it.id }
        if (topVideo.isNotEmpty()) item {
            SectionTitle("Lo más visto en la casa")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) { items(topVideo, key = { "tv" + it.id }) { v -> VideoCard(v, null, api, nav) } }
        }
        val watching = d.watching.mapNotNull { w -> videoLib.byId(w.id)?.let { w to it } }
        if (watching.isNotEmpty()) item {
            SectionTitle("Lo que están viendo los demás")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(watching, key = { (w, v) -> "w${w.name}${v.id}" }) { (w, v) -> VideoCard(v, "Lo está viendo ${w.name}", api, nav) }
            }
        }
        if (d.genres.isNotEmpty()) item {
            SectionTitle("Géneros por descubrir")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(d.genres, key = { "g$it" }) { g ->
                    val first = library.albums.entries.firstOrNull { (_, t) -> t.any { it.genres.contains(g) } }
                    Box(Modifier.padding(6.dp).width(160.dp).height(80.dp)
                        .tvFocusable(RoundedCornerShape(8.dp)) { first?.let { nav.openAlbum(it.key) } }
                        .background(Brush.linearGradient(listOf(colorFor(g), CR.AzulPanel))).padding(10.dp),
                        contentAlignment = Alignment.BottomStart) {
                        Text(g, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

@Composable
private fun AlbumCard(folder: String, library: Library, api: Api, nav: Nav) {
    val tracks = library.albums[folder] ?: return
    MediaCard(albumTitle(folder, tracks), tracks.first().artistName(), api.posterUrl(tracks.first()), api, icon = Icons.Filled.Album, aspect = 1f) { nav.openAlbum(folder) }
}

@Composable
private fun VideoCard(v: MediaItem, sub: String?, api: Api, nav: Nav) {
    MediaCard(v.series ?: v.title, sub ?: if (v.isEpisode) "Serie" else v.year?.toString(), api.posterUrl(v), api) {
        if (v.isEpisode) nav.openSeries(v.seriesKey!!) else nav.openMovie(v)
    }
}
