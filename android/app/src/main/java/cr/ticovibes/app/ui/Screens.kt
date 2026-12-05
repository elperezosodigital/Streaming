package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs

enum class Tab(val label: String, val icon: ImageVector) {
    Inicio("Inicio", Icons.Filled.Home),
    Peliculas("Películas", Icons.Filled.Movie),
    Series("Series", Icons.Filled.Tv),
    Musica("Música", Icons.Filled.MusicNote),
    Buscar("Buscar", Icons.Filled.Search),
    Ajustes("Ajustes", Icons.Filled.Settings),
}

/** Acciones que las pantallas piden a la actividad. */
interface Nav {
    fun openMovie(item: MediaItem)
    fun openSeries(name: String)
    fun openAlbum(folder: String)
    fun play(queue: List<MediaItem>, index: Int, resume: Boolean)
}

/** Botón que se ve bien con el control remoto. */
@Composable
fun TvButton(text: String, icon: ImageVector?, primary: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Row(
        modifier
            .tvFocusable(RoundedCornerShape(10.dp), onClick = onClick)
            .background(if (primary) CR.Rojo else CR.AzulPanel)
            .padding(horizontal = 18.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) { Icon(icon, null); Spacer(Modifier.width(8.dp)) }
        Text(text, fontWeight = FontWeight.Bold)
    }
}

@Composable
fun HomeScreen(
    library: Library?,
    loading: Boolean,
    error: String?,
    api: Api,
    prefs: Prefs,
    tab: Tab,
    onTab: (Tab) -> Unit,
    refreshTick: Int,
    isTv: Boolean,
    nav: Nav,
    onReload: () -> Unit,
    onRescan: () -> Unit,
    onChangeServer: () -> Unit,
) {
    val firstTab = remember { FocusRequester() }
    LaunchedEffect(isTv) { if (isTv) runCatching { firstTab.requestFocus() } }

    Column(Modifier.fillMaxSize()) {
        // Barra superior: nombre + pestañas
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.padding(end = 18.dp)) {
                Text("TicoVibes", fontWeight = FontWeight.Black, style = MaterialTheme.typography.titleLarge)
                FlagStripe(Modifier.width(96.dp), height = 6.dp)
            }
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                Tab.entries.forEachIndexed { i, t ->
                    val selected = t == tab
                    Row(
                        Modifier
                            .padding(horizontal = 3.dp)
                            .then(if (i == 0) Modifier.focusRequester(firstTab) else Modifier)
                            .tvFocusable(RoundedCornerShape(20.dp), onClick = { onTab(t) })
                            .background(if (selected) CR.Rojo else Color.Transparent)
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(t.icon, null, Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(t.label, fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal)
                    }
                }
            }
        }

        Box(Modifier.fillMaxSize().padding(horizontal = 10.dp)) {
            when {
                tab == Tab.Ajustes -> SettingsTab(library, api, onRescan, onChangeServer)
                library == null && loading -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
                library == null -> ErrorBox(error ?: "No se pudo cargar la biblioteca", onReload)
                else -> when (tab) {
                    Tab.Inicio -> HomeTab(library, api, prefs, refreshTick, nav)
                    Tab.Peliculas -> MovieGrid(library.movies.sortedBy { it.title.lowercase() }, api, prefs, nav)
                    Tab.Series -> SeriesGrid(library, api, nav)
                    Tab.Musica -> AlbumGrid(library, api, nav)
                    Tab.Buscar -> SearchTab(library, api, nav)
                    Tab.Ajustes -> Unit
                }
            }
        }
    }
}

@Composable
private fun ErrorBox(msg: String, onRetry: () -> Unit) {
    Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(msg, color = MaterialTheme.colorScheme.error)
        Spacer(Modifier.height(16.dp))
        TvButton("Reintentar", Icons.Filled.Refresh, onClick = onRetry)
    }
}

@Composable
private fun HomeTab(library: Library, api: Api, prefs: Prefs, refreshTick: Int, nav: Nav) {
    val continuing = remember(library, refreshTick) { prefs.continueWatching().mapNotNull { library.byId(it) }.take(20) }
    if (library.items.isEmpty()) {
        Box(Modifier.fillMaxSize(), Alignment.Center) {
            Text("La biblioteca está vacía. Agrega carpetas en el panel del servidor y escanéalas.", color = CR.Texto2)
        }
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) {
        if (continuing.isNotEmpty()) item {
            SectionTitle("Continuar viendo")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(continuing, key = { it.id }) { item ->
                    val label = item.series?.let { s -> listOfNotNull(s, item.episodeLabel()).joinToString(" · ") }
                    MediaCard(item.series ?: item.title, label ?: item.year?.toString(), api.posterUrl(item), api,
                        progress = prefs.progress(item.id)) { nav.play(queueFor(library, item), queueFor(library, item).indexOf(item), true) }
                }
            }
        }
        if (library.recent.isNotEmpty()) item {
            SectionTitle("Agregados recientemente")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(library.recent, key = { "r" + it.id }) { item ->
                    MediaCard(item.series ?: item.title, item.episodeLabel() ?: item.year?.toString(), api.posterUrl(item), api,
                        progress = prefs.progress(item.id)) {
                        if (item.isEpisode) nav.openSeries(item.series!!) else nav.openMovie(item)
                    }
                }
            }
        }
        if (library.movies.isNotEmpty()) item {
            SectionTitle("Películas")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(library.movies.take(30), key = { "m" + it.id }) { item ->
                    MediaCard(item.title, item.year?.toString(), api.posterUrl(item), api, progress = prefs.progress(item.id)) { nav.openMovie(item) }
                }
            }
        }
        if (library.series.isNotEmpty()) item {
            SectionTitle("Series")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(library.series.entries.take(30).toList(), key = { "s" + it.key }) { (name, eps) ->
                    MediaCard(name, "${eps.size} episodios", eps.firstNotNullOfOrNull { api.posterUrl(it) }, api) { nav.openSeries(name) }
                }
            }
        }
        if (library.albums.isNotEmpty()) item {
            SectionTitle("Música")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(library.albums.entries.take(30).toList(), key = { "a" + it.key }) { (folder, tracks) ->
                    MediaCard(folder.substringAfterLast(" / "), "${tracks.size} canciones", null, api,
                        icon = Icons.Filled.Album) { nav.openAlbum(folder) }
                }
            }
        }
    }
}

/** Para "Continuar viendo": un episodio sigue con el resto de la serie. */
fun queueFor(library: Library, item: MediaItem): List<MediaItem> = when {
    item.isEpisode -> library.series[item.series] ?: listOf(item)
    item.isAudio -> library.albums[item.folder] ?: listOf(item)
    else -> listOf(item)
}

@Composable
private fun MovieGrid(movies: List<MediaItem>, api: Api, prefs: Prefs, nav: Nav) {
    if (movies.isEmpty()) return EmptyText("No hay películas todavía.")
    LazyVerticalGrid(GridCells.Adaptive(150.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) {
        items(movies, key = { it.id }) { item ->
            MediaCard(item.title, item.year?.toString(), api.posterUrl(item), api, progress = prefs.progress(item.id), width = 170.dp) { nav.openMovie(item) }
        }
    }
}

@Composable
private fun SeriesGrid(library: Library, api: Api, nav: Nav) {
    if (library.series.isEmpty()) return EmptyText("No hay series todavía. Se reconocen por carpetas \"Temporada 1\" o nombres como S01E02.")
    LazyVerticalGrid(GridCells.Adaptive(150.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) {
        items(library.series.entries.toList(), key = { it.key }) { (name, eps) ->
            val seasons = eps.mapNotNull { it.season }.distinct().size
            MediaCard(name, if (seasons > 1) "$seasons temporadas" else "${eps.size} episodios",
                eps.firstNotNullOfOrNull { api.posterUrl(it) }, api, width = 170.dp) { nav.openSeries(name) }
        }
    }
}

@Composable
private fun AlbumGrid(library: Library, api: Api, nav: Nav) {
    if (library.albums.isEmpty()) return EmptyText("Todavía no hay música. Cuando agregues una carpeta de música aparecerá aquí.")
    LazyVerticalGrid(GridCells.Adaptive(150.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) {
        items(library.albums.entries.toList(), key = { it.key }) { (folder, tracks) ->
            MediaCard(folder.substringAfterLast(" / "), folder.substringBeforeLast(" / ", "${tracks.size} canciones"), null, api,
                width = 170.dp, icon = Icons.Filled.Album) { nav.openAlbum(folder) }
        }
    }
}

@Composable
private fun EmptyText(text: String) {
    Box(Modifier.fillMaxSize().padding(24.dp), Alignment.Center) { Text(text, color = CR.Texto2) }
}

@Composable
private fun SearchTab(library: Library, api: Api, nav: Nav) {
    var q by remember { mutableStateOf("") }
    val results = remember(q, library) {
        val n = q.trim().lowercase()
        if (n.length < 2) emptyList() else library.items.filter {
            it.title.lowercase().contains(n) || it.folder.lowercase().contains(n) || (it.series?.lowercase()?.contains(n) == true)
        }.take(100)
    }
    Column(Modifier.fillMaxSize()) {
        OutlinedTextField(q, { q = it }, label = { Text("Buscar películas, series o canciones") }, singleLine = true,
            leadingIcon = { Icon(Icons.Filled.Search, null) }, modifier = Modifier.fillMaxWidth().padding(6.dp))
        LazyColumn(contentPadding = PaddingValues(bottom = 32.dp)) {
            items(results, key = { it.id }) { item ->
                ListRow(item.title, item.series ?: item.folder, if (item.isAudio) "♪" else item.episodeLabel()) {
                    when {
                        item.isEpisode -> nav.openSeries(item.series!!)
                        item.isAudio -> nav.openAlbum(item.folder)
                        else -> nav.openMovie(item)
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsTab(library: Library?, api: Api, onRescan: () -> Unit, onChangeServer: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(8.dp)) {
        SectionTitle("Servidor")
        Text(api.baseUrl)
        if (library != null) {
            Text("${library.movies.size} películas · ${library.series.size} series · ${library.music.size} canciones", color = CR.Texto2)
            library.scannedAt?.let { Text("Último escaneo: $it", color = CR.Texto2) }
            if (!library.ffmpeg) Text("El servidor no tiene ffmpeg: algunos MKV/AVI podrían no reproducirse.", color = CR.Dorado)
        }
        Spacer(Modifier.height(18.dp))
        Row {
            TvButton("Escanear biblioteca", Icons.Filled.Refresh, onClick = onRescan)
            Spacer(Modifier.width(12.dp))
            TvButton("Cambiar servidor", Icons.Filled.Dns, primary = false, onClick = onChangeServer)
        }
        Spacer(Modifier.height(24.dp))
        Text("TicoVibes 0.1 · Hecho con orgullo tico 🇨🇷", color = CR.Texto2)
    }
}

// ---------- Detalle ----------

@Composable
fun MovieScreen(item: MediaItem, api: Api, prefs: Prefs, refreshTick: Int, isTv: Boolean, nav: Nav) {
    val pos = remember(item.id, refreshTick) { prefs.position(item.id) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(item.id) { if (isTv) runCatching { focus.requestFocus() } }
    BoxWithConstraints(Modifier.fillMaxSize().padding(20.dp)) {
        val wide = maxWidth > 600.dp
        val info: @Composable ColumnScope.() -> Unit = {
            Text(item.title, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Text(listOfNotNull(item.year?.toString(), item.ext.uppercase(), formatSize(item.size)).joinToString("  ·  "), color = CR.Texto2)
            Text(item.folder, color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            item.overview?.let { Spacer(Modifier.height(12.dp)); Text(it) }
            Spacer(Modifier.height(22.dp))
            Row {
                if (pos > 0) {
                    TvButton("Continuar desde ${formatTime(pos)}", Icons.Filled.PlayArrow, modifier = Modifier.focusRequester(focus)) {
                        nav.play(listOf(item), 0, true)
                    }
                    Spacer(Modifier.width(12.dp))
                    TvButton("Desde el inicio", Icons.Filled.Replay, primary = false) { nav.play(listOf(item), 0, false) }
                } else {
                    TvButton("Reproducir", Icons.Filled.PlayArrow, modifier = Modifier.focusRequester(focus)) { nav.play(listOf(item), 0, false) }
                }
            }
        }
        if (wide) Row {
            Poster(item.title, api.posterUrl(item), api, Modifier.width(220.dp).aspectRatio(2f / 3f).background(Color.Black, RoundedCornerShape(12.dp)))
            Spacer(Modifier.width(28.dp))
            Column(content = info)
        } else Column {
            Poster(item.title, api.posterUrl(item), api, Modifier.fillMaxWidth().height(220.dp))
            Spacer(Modifier.height(16.dp))
            info()
        }
    }
}

@Composable
fun SeriesScreen(name: String, episodes: List<MediaItem>, api: Api, prefs: Prefs, refreshTick: Int, isTv: Boolean, nav: Nav) {
    val seasons = remember(episodes) { episodes.map { it.season ?: 0 }.distinct().sorted() }
    // Arranca en la temporada del próximo episodio por ver.
    val next = remember(episodes, refreshTick) {
        episodes.firstOrNull { prefs.position(it.id) > 0 } ?: episodes.firstOrNull { !prefs.isWatched(it.id) } ?: episodes.first()
    }
    var season by remember(name) { mutableIntStateOf(next.season ?: 0) }
    val shown = episodes.filter { (it.season ?: 0) == season }
    val focus = remember { FocusRequester() }
    LaunchedEffect(name) { if (isTv) runCatching { focus.requestFocus() } }

    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 16.dp), contentPadding = PaddingValues(bottom = 32.dp)) {
        item {
            Text(name, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 16.dp))
            Text("${episodes.size} episodios", color = CR.Texto2)
            Spacer(Modifier.height(14.dp))
            val label = next.episodeLabel()?.let { "Ver $it" } ?: "Reproducir"
            TvButton(if (prefs.position(next.id) > 0) "Continuar ${next.episodeLabel() ?: ""}" else label, Icons.Filled.PlayArrow,
                modifier = Modifier.focusRequester(focus)) { nav.play(episodes, episodes.indexOf(next), true) }
            if (seasons.size > 1) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 14.dp)) {
                    seasons.forEach { s ->
                        Box(
                            Modifier.padding(end = 8.dp)
                                .tvFocusable(RoundedCornerShape(18.dp)) { season = s }
                                .background(if (s == season) CR.Dorado else CR.AzulPanel)
                                .padding(horizontal = 14.dp, vertical = 8.dp),
                        ) { Text(if (s == 0) "Otros" else "Temporada $s", color = if (s == season) CR.AzulNoche else CR.Blanco, fontWeight = FontWeight.Bold) }
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
        }
        itemsIndexed(shown, key = { _, it -> it.id }) { _, ep ->
            ListRow(ep.title, formatSize(ep.size), ep.episodeLabel(), prefs.progress(ep.id), prefs.isWatched(ep.id)) {
                nav.play(episodes, episodes.indexOf(ep), true)
            }
        }
    }
}

@Composable
fun AlbumScreen(folder: String, tracks: List<MediaItem>, isTv: Boolean, nav: Nav) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(folder) { if (isTv) runCatching { focus.requestFocus() } }
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 16.dp), contentPadding = PaddingValues(bottom = 32.dp)) {
        item {
            Text(folder.substringAfterLast(" / "), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 16.dp))
            Text(folder.substringBeforeLast(" / ", ""), color = CR.Texto2)
            Spacer(Modifier.height(14.dp))
            Row {
                TvButton("Reproducir todo", Icons.Filled.PlayArrow, modifier = Modifier.focusRequester(focus)) { nav.play(tracks, 0, false) }
                Spacer(Modifier.width(12.dp))
                TvButton("Aleatorio", Icons.Filled.Shuffle, primary = false) { nav.play(tracks.shuffled(), 0, false) }
            }
            Spacer(Modifier.height(10.dp))
        }
        itemsIndexed(tracks, key = { _, it -> it.id }) { i, t ->
            ListRow(t.title, t.ext.uppercase(), "${i + 1}") { nav.play(tracks, i, false) }
        }
    }
}
