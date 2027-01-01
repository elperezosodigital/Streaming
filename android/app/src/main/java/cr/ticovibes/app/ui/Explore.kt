package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Album
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Shuffle
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.HomeCatalog
import cr.ticovibes.app.data.catalogHome
import cr.ticovibes.app.data.catalogDetails
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/**
 * Explorar: invita a salir de la rutina. Lo nuevo, lo que escucha la familia, lo más escuchado y
 * visto en la casa, lo que ven los demás y géneros por descubrir (el servidor manda solo ids).
 */
@Composable
fun ExploreTab(library: Library, videoLib: Library, api: Api, prefs: Prefs, nav: Nav, mySongs: Set<String>, musicOnly: Boolean = false,
               header: (androidx.compose.foundation.lazy.LazyListScope.() -> Unit)? = null) {
    var data by remember { mutableStateOf<Api.Explore?>(null) }
    var failed by remember { mutableStateOf(false) }
    // Top 100 abierto (Apple Music o Spotify): se muestra en lugar de Explorar; Atrás vuelve.
    var openChart by remember { mutableStateOf<Api.ChartSummary?>(null) }
    // Mezcla «Para ti» abierta: igual, se muestra en lugar de Explorar.
    var openMix by remember { mutableStateOf<Api.Mix?>(null) }
    var mixes by remember { mutableStateOf<List<Api.Mix>>(emptyList()) }
    openMix?.let { m ->
        androidx.activity.compose.BackHandler { openMix = null }
        MixScreen(m, library, api, nav) { openMix = null }
        return
    }
    openChart?.let { c ->
        androidx.activity.compose.BackHandler { openChart = null }
        ChartScreen(c, library, api, nav) { openChart = null }
        return
    }
    LaunchedEffect(api.baseUrl, api.authHeader) {
        runCatching { api.explore() }.onSuccess { data = it; failed = false }.onFailure { failed = true }
    }
    LaunchedEffect(api.baseUrl, api.authHeader, "mixes") { runCatching { api.mixes() }.onSuccess { mixes = it } }
    var remoteHome by remember(api.baseUrl, api.authHeader, library.catalogOnly) { mutableStateOf<HomeCatalog?>(null) }
    var remoteHomeError by remember(api.baseUrl, api.authHeader, library.catalogOnly) { mutableStateOf(false) }
    var retryRemote by remember(api.baseUrl, api.authHeader) { mutableIntStateOf(0) }
    LaunchedEffect(api.baseUrl, api.authHeader, library.catalogOnly, retryRemote) {
        if (!library.catalogOnly) return@LaunchedEffect
        remoteHome = null
        remoteHomeError = false
        try {
            val home = api.catalogHome()
            currentCoroutineContext().ensureActive()
            remoteHome = home
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) {
            currentCoroutineContext().ensureActive()
            remoteHomeError = true
        }
    }

    val folderOf = remember(library) { library.music.associate { it.id to it.folder } }
    val wanted = remember(data, musicOnly) {
        data?.let { d -> (d.surprise + d.family.flatMap { it.songs } + d.topMusic).distinct() }.orEmpty()
    }
    ResolveIds(api, library, wanted)
    if (!musicOnly) ResolveIds(api, videoLib, remember(data) { data?.let { d -> (d.newest + d.topVideo + d.watching.map { it.id }).distinct() }.orEmpty() })
    fun albumsOf(ids: List<String>): List<String> = if (library.catalogOnly)
        ids.mapNotNull { library.byId(it)?.takeIf { s -> s.isAudio && s.catalogAlbum != null } }.distinctBy { it.catalogAlbum }.map { it.id }
    else ids.mapNotNull { folderOf[it] }.distinct().filter { library.albums.containsKey(it) }
    // Sorpréndeme: la mezcla la arma el servidor (no está en su biblioteca, parecida a lo que escucha, varios artistas).
    val surprise = remember(data, library, library.revision, mySongs) {
        data?.surprise.orEmpty().mapNotNull { library.byId(it) }.filter { it.isAudio && !mySongs.contains(it.id) }
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        // En el celular, Música pone arriba su lista (Playlists, Artistas…) y debajo todo lo de Explorar.
        header?.invoke(this)
        if (library.catalogOnly) item {
            val albums = remoteHome?.albums.orEmpty()
            if (albums.isNotEmpty()) {
                SectionTitle("Lo nuevo en TicoVibes")
                LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                    items(albums.take(20), key = { it.getString("id") }) { row ->
                        MediaCard(row.getString("title"), row.optString("artist"),
                            api.absolute("/art/" + row.getString("coverId")), api,
                            width = 160.dp, icon = Icons.Filled.Album, aspect = 1f) {
                            nav.openAlbum(row.getString("id"))
                        }
                    }
                }
            } else if (remoteHomeError) {
                TvButton("Reintentar álbumes recientes", Icons.Filled.Album, primary = false) { retryRemote++ }
            } else if (remoteHome == null) {
                CircularProgressIndicator(Modifier.padding(16.dp), color = CR.Dorado)
            }
        }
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
        if (mixes.isNotEmpty()) item { MixesRow(mixes, library, api) { openMix = it } }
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
        val newAlbums = if (library.catalogOnly) emptyList() else albumsOf(newest.filter { it.isAudio }.map { it.id }) // arriba ya salieron
        // En la tele (estilo Netflix) películas y series tienen sus pestañas: aquí solo va la música.
        val newVideos = if (musicOnly) emptyList() else newest.filter { it.isVideo }.distinctBy { it.seriesKey ?: it.id }
        if (newAlbums.isNotEmpty() || newVideos.isNotEmpty()) item {
            SectionTitle("Lo nuevo en TicoVibes")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(newAlbums.take(20), key = { "na$it" }) { f -> AlbumCard(f, library, api, nav) }
                items(newVideos.take(20), key = { "nv" + it.id }) { v -> VideoCard(v, null, api, nav) }
            }
        }
        // Los Top 100 van justo después de lo nuevo.
        val mainCharts = d.charts.filter { it.genre == null }
        val genreCharts = d.charts.filter { it.genre != null }
        if (mainCharts.isNotEmpty()) item {
            SectionTitle("Top 100")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) { items(mainCharts, key = { "c" + it.id }) { c -> ChartCard(c) { openChart = c } } }
        }
        if (genreCharts.isNotEmpty()) item {
            SectionTitle("Top 100 por género")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) { items(genreCharts, key = { "c" + it.id }) { c -> ChartCard(c) { openChart = c } } }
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
            SectionTitle("Lo más escuchado por ti y tus amigos")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) { items(top, key = { "t$it" }) { a -> AlbumCard(a, library, api, nav) } }
        }
        val topVideo = if (musicOnly) emptyList() else d.topVideo.mapNotNull { videoLib.byId(it) }.distinctBy { it.seriesKey ?: it.id }
        if (topVideo.isNotEmpty()) item {
            SectionTitle("Lo más visto por ti y tus amigos")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) { items(topVideo, key = { "tv" + it.id }) { v -> VideoCard(v, null, api, nav) } }
        }
        val watching = if (musicOnly) emptyList() else d.watching.mapNotNull { w -> videoLib.byId(w.id)?.let { w to it } }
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
                    Box(Modifier.padding(6.dp).width(160.dp).height(80.dp)
                        .tvFocusable(RoundedCornerShape(8.dp)) { nav.openGenre(g) }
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
    if (library.catalogOnly) { // aquí «folder» es una canción del álbum (albumsOf)
        val s = library.byId(folder) ?: return
        MediaCard(s.album ?: s.title, s.artistName(), api.posterUrl(s), api, icon = Icons.Filled.Album, aspect = 1f) { s.catalogAlbum?.let(nav::openAlbum) }
        return
    }
    val tracks = library.albums[folder] ?: return
    MediaCard(albumTitle(folder, tracks), tracks.first().artistName(), api.posterUrl(tracks.first()), api, icon = Icons.Filled.Album, aspect = 1f) { nav.openAlbum(folder) }
}

@Composable
private fun VideoCard(v: MediaItem, sub: String?, api: Api, nav: Nav) {
    MediaCard(v.series ?: v.title, sub ?: if (v.isEpisode) "Serie" else v.year?.toString(), api.posterUrl(v), api) {
        if (v.isEpisode) nav.openSeries(v.seriesKey!!) else nav.openMovie(v)
    }
}

// ---------- Top 100 de Apple Music y Spotify ----------
private fun chartColors(source: String) = if (source == "spotify") listOf(Color(0xFF1ED760), Color(0xFF0B5F2A)) else listOf(Color(0xFFFA2D48), Color(0xFFA8183C))
private fun sourceName(source: String) = if (source == "spotify") "Spotify" else "Apple Music"

/** Imagen de internet (Apple o Spotify): sin los encabezados del server, para no mandar la sesión a otro sitio. */
@Composable
private fun WebImage(url: String?, modifier: Modifier, alpha: Float = 1f) {
    if (url == null) return
    coil.compose.AsyncImage(url, null, contentScale = androidx.compose.ui.layout.ContentScale.Crop, alpha = alpha, modifier = modifier)
}

@Composable
private fun ChartCard(c: Api.ChartSummary, onClick: () -> Unit) {
    Column(Modifier.width(150.dp).padding(6.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(1f).tvFocusable(RoundedCornerShape(8.dp), onClick = onClick)
            .background(Brush.linearGradient(chartColors(c.source)), RoundedCornerShape(8.dp)), contentAlignment = Alignment.BottomStart) {
            WebImage(c.cover, Modifier.fillMaxSize(), alpha = 0.45f)
            Column(Modifier.padding(10.dp)) {
                Text(sourceName(c.source).uppercase(), style = MaterialTheme.typography.labelSmall, color = Color.White)
                Text(c.genre ?: c.title.removePrefix("Top 100 "), fontWeight = FontWeight.Black, color = Color.White, maxLines = 2,
                    style = MaterialTheme.typography.titleMedium)
            }
        }
        Spacer(Modifier.height(6.dp))
        Text(c.genre?.let { "Top ${c.count}: $it" } ?: c.title, style = MaterialTheme.typography.bodyMedium, maxLines = 1)
        Text("${c.inLibrary} de ${c.count} ya están", style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
    }
}

/** Una lista completa: lo que está en TicoVibes se toca; lo demás dice si ya está en Pedidos. */
@Composable
private fun ChartScreen(c: Api.ChartSummary, library: Library, api: Api, nav: Nav, onBack: () -> Unit) {
    var list by remember(api.baseUrl, api.authHeader, c.id) { mutableStateOf<Api.ChartList?>(null) }
    var failed by remember(api.baseUrl, api.authHeader, c.id) { mutableStateOf(false) }
    var retryList by remember(api.baseUrl, api.authHeader, c.id) { mutableIntStateOf(0) }
    LaunchedEffect(api.baseUrl, api.authHeader, c.id, retryList) {
        list = null
        failed = false
        try {
            val next = api.chart(c.id)
            currentCoroutineContext().ensureActive()
            list = next
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { failed = true }
    }
    val songs = list?.songs.orEmpty()
    val ids = remember(list) { songs.mapNotNull { it.id } }
    var remote by remember(api.baseUrl, api.authHeader, c.id, ids) { mutableStateOf<List<MediaItem>?>(null) }
    var remoteError by remember(api.baseUrl, api.authHeader, c.id, ids) { mutableStateOf<String?>(null) }
    var retrySongs by remember(api.baseUrl, api.authHeader, c.id, ids) { mutableIntStateOf(0) }
    LaunchedEffect(api.baseUrl, api.authHeader, c.id, list, ids, library.catalogOnly, retrySongs) {
        if (!library.catalogOnly || list == null) return@LaunchedEffect
        remote = null
        remoteError = null
        try {
            val rows = api.catalogDetails(ids)
            currentCoroutineContext().ensureActive()
            remote = rows.filter { it.isAudio }
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            remoteError = e.message ?: "No se pudo abrir la lista"
        }
    }
    if (library.catalogOnly && list != null && (remoteError != null || remote == null)) {
        Column(Modifier.padding(16.dp)) {
            TvButton("Atrás", null, primary = false, onClick = onBack)
            if (remoteError != null) {
                Text(remoteError.orEmpty())
                TvButton("Reintentar", Icons.Filled.Refresh) { retrySongs++ }
            } else CircularProgressIndicator()
        }
        return
    }
    val byId = remember(list, library, remote) {
        if (library.catalogOnly) remote.orEmpty().associateBy { it.id }
        else ids.mapNotNull { library.byId(it) }.associateBy { it.id }
    }
    val here = remember(songs, byId) { songs.mapNotNull { s -> s.id?.let { byId[it] } } }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 110.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 8.dp)) {
                TvButton("Atrás", null, primary = false, onClick = onBack)
            }
            Text(sourceName(c.source) + if (c.genre != null && c.source == "apple") " · Costa Rica" else "", color = CR.Texto2, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 12.dp))
            Text(c.genre?.let { "Top ${c.count}: $it" } ?: c.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("${here.size} en TicoVibes", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            Row(Modifier.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                TvButton("Reproducir", Icons.Filled.PlayArrow) { if (here.isNotEmpty()) nav.play(here, 0, false) }
                TvButton("Aleatorio", Icons.Filled.Shuffle, primary = false) { if (here.isNotEmpty()) nav.play(here.shuffled(), 0, false) }
            }
            if (list == null) Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) {
                if (failed) TvButton("Reintentar lista", Icons.Filled.Refresh) { retryList++ } else CircularProgressIndicator(color = CR.Dorado)
            }
        }
        items(songs, key = { "s" + it.rank }) { s ->
            val item = s.id?.let { byId[it] }
            val rowMod = if (item != null) Modifier.tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { nav.play(here, here.indexOf(item).coerceAtLeast(0), false) } else Modifier
            Column {
                Row(Modifier.fillMaxWidth().then(rowMod).padding(horizontal = 6.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("${s.rank}", color = CR.Texto2, modifier = Modifier.width(34.dp))
                    Box(Modifier.size(44.dp).background(CR.AzulPanel, RoundedCornerShape(4.dp))) {
                        if (item != null) Poster(item.album ?: item.folder, api.posterUrl(item), api, Modifier.fillMaxSize(), Icons.Filled.Album)
                        else WebImage(s.art, Modifier.fillMaxSize())
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(s.title, maxLines = 1, color = if (item != null) CR.Blanco else CR.Texto2)
                        Text(s.artist, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
                    }
                    if (item == null) Text(if (s.requested) "En pedidos" else "No está", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                }
                HorizontalDivider(Modifier.padding(start = 90.dp), color = CR.AzulPanel)
            }
        }
    }
}
