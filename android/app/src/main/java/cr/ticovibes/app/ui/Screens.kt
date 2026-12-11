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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.activity.compose.BackHandler
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.nestedscroll.nestedScroll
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
import cr.ticovibes.app.data.Route
import cr.ticovibes.app.data.Show
import kotlinx.coroutines.launch

/** Los mismos menús en todos los aparatos: Radio, Explorar y Biblioteca (en la tele, también Ajustes). */
enum class Tab(val label: String, val icon: ImageVector) {
    Radio("Radio", Icons.Filled.Radio),
    Explorar("Explorar", Icons.Filled.Explore),
    Biblioteca("Biblioteca", Icons.Filled.LibraryMusic),
    Ajustes("Ajustes", Icons.Filled.Settings),
}

/** ¿Es la tele (Fire TV / Android TV)? Allí no se descarga nada. */
object Device { var isTv = false }

/** Acciones que las pantallas piden a la actividad. */
interface Nav {
    fun openMovie(item: MediaItem)
    fun openSeries(key: String)
    fun openAlbum(folder: String)
    fun openArtist(name: String)
    fun openDownloads()
    fun play(queue: List<MediaItem>, index: Int, resume: Boolean)
    /** Aleatorio de toda la biblioteca de música: no se detiene, al acabarse vuelve a mezclar. */
    fun shuffleAll(items: List<MediaItem>) { play(items.shuffled(), 0, false) }
    /** Descargar para ver sin conexión (en video pregunta la calidad). */
    fun download(items: List<MediaItem>)
    fun retry(d: cr.ticovibes.app.Download)
    /** Tu año en TicoVibes (resumen anual). */
    fun openResumen() {}
}

/** Pestaña de texto con una raya roja debajo cuando está elegida (sin forma de pastilla). */
@Composable
fun UnderlineTab(label: String, selected: Boolean, icon: ImageVector? = null, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Column(
        modifier
            .padding(horizontal = 2.dp)
            .tvFocusable(RoundedCornerShape(6.dp), grow = 1.04f, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) { Icon(icon, null, Modifier.size(18.dp), tint = if (selected) CR.Blanco else CR.Texto2); Spacer(Modifier.width(6.dp)) }
            Text(label, color = if (selected) CR.Blanco else CR.Texto2, fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal)
        }
        Spacer(Modifier.height(5.dp))
        Box(Modifier.width(28.dp).height(3.dp).background(if (selected) CR.Rojo else Color.Transparent))
    }
}

/** Botón que se ve bien con el control remoto. */
@Composable
fun TvButton(text: String, icon: ImageVector?, primary: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Row(
        modifier
            .tvFocusable(RoundedCornerShape(6.dp), onClick = onClick)
            .background(if (primary) CR.Rojo else CR.AzulPanel)
            .padding(horizontal = 18.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val c = if (primary) CR.OnAcento else CR.Blanco
        if (icon != null) { Icon(icon, null, tint = c); Spacer(Modifier.width(8.dp)) }
        Text(text, fontWeight = FontWeight.Bold, color = c)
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
    onChangeServer: () -> Unit,
    onDeviceName: (String) -> Unit,
    onTheme: (TicoPalette) -> Unit,
    onSwitchUser: () -> Unit,
    offline: Boolean = false,
    onCheckUpdate: () -> Unit = {},
    mySongs: Set<String> = emptySet(),
    onMyMusic: (add: List<String>, remove: List<String>) -> Unit = { _, _ -> },
) {
    // Biblioteca → Música, Películas o Series (con "atrás" para volver a la lista).
    var section by rememberSaveable { mutableStateOf<String?>(null) }
    BackHandler(enabled = tab == Tab.Biblioteca && section != null) { section = null }
    val pick: (Tab) -> Unit = { t -> if (t == tab && t == Tab.Biblioteca) section = null; onTab(t) }
    // Fuera de casa no llegan películas ni series: solo se ven las descargadas en este aparato (sin avisos).
    val videoLib = remember(library, Route.away, cr.ticovibes.app.Downloads.list.size) {
        if (library != null && Route.away && !offline) cr.ticovibes.app.Downloads.offlineLibrary(prefs.userId) else library
    }
    val title = when (tab) {
        Tab.Biblioteca -> when (section) { "musica" -> "Música"; "peliculas" -> "Películas"; "series" -> "Series"; else -> "Biblioteca" }
        Tab.Ajustes -> "Perfil"
        else -> tab.label
    }
    val content: @Composable () -> Unit = {
        when {
            tab == Tab.Ajustes -> SettingsTab(library, api, prefs, onReload, onChangeServer, onDeviceName, onTheme, onSwitchUser, onCheckUpdate)
            tab == Tab.Radio -> RadioTab(api)
            library == null && loading -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
            library == null -> ErrorBox(error ?: "No se pudo cargar la biblioteca", onReload)
            tab == Tab.Explorar -> ExploreTab(library, videoLib ?: library, api, prefs, nav, mySongs)
            else -> when (section) {
                "musica" -> MusicTab(library, api, nav, prefs.isAdmin, mySongs, onMyMusic)
                "peliculas" -> VideoSection(videoLib ?: library, api, prefs, refreshTick, nav, series = false)
                "series" -> VideoSection(videoLib ?: library, api, prefs, refreshTick, nav, series = true)
                else -> LibraryHome(library, videoLib ?: library, api, nav) { section = it }
            }
        }
    }
    val offlineBar: @Composable () -> Unit = {
        if (offline) {
            Row(Modifier.fillMaxWidth().background(CR.AzulPanel).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.CloudOff, null, tint = CR.Texto2, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Sin conexión: solo se ven tus descargas.", color = CR.Texto2, modifier = Modifier.weight(1f))
                TvButton("Reintentar", Icons.Filled.Refresh, primary = false, onClick = onReload)
            }
        }
    }

    if (isTv) {
        // Tele: barra a la izquierda con Radio, Explorar, Biblioteca y Ajustes.
        val first = remember { FocusRequester() }
        LaunchedEffect(Unit) { runCatching { first.requestFocus() } }
        Row(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxHeight().width(112.dp).background(CR.AzulPanel.copy(alpha = 0.6f)).padding(vertical = 18.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                FlagStripe(Modifier.width(56.dp), height = 5.dp)
                Spacer(Modifier.height(10.dp))
                Tab.entries.forEachIndexed { i, t ->
                    val on = t == tab
                    Column(
                        (if (i == 0) Modifier.focusRequester(first) else Modifier)
                            .tvFocusable(RoundedCornerShape(8.dp), grow = 1.06f) { pick(t) }
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Icon(t.icon, null, tint = if (on) CR.Rojo else CR.Texto2, modifier = Modifier.size(26.dp))
                        Text(t.label, color = if (on) CR.Blanco else CR.Texto2, style = MaterialTheme.typography.labelSmall,
                            fontWeight = if (on) FontWeight.Bold else FontWeight.Normal)
                    }
                }
            }
            Column(Modifier.weight(1f).fillMaxHeight()) {
                offlineBar()
                Text(title, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Black,
                    modifier = Modifier.padding(start = 18.dp, top = 14.dp, bottom = 4.dp))
                Box(Modifier.fillMaxSize().padding(horizontal = 12.dp)) { content() }
            }
        }
        return
    }

    // Celular y tablet: título grande con la foto del perfil arriba a la derecha y la barra flotante abajo,
    // que se esconde al bajar y vuelve al subir (como en el iPhone).
    var barHidden by remember { mutableStateOf(false) }
    val scrollWatch = remember {
        object : androidx.compose.ui.input.nestedscroll.NestedScrollConnection {
            var acc = 0f
            override fun onPreScroll(available: androidx.compose.ui.geometry.Offset, source: androidx.compose.ui.input.nestedscroll.NestedScrollSource): androidx.compose.ui.geometry.Offset {
                val dy = available.y
                if (dy == 0f) return androidx.compose.ui.geometry.Offset.Zero
                if ((acc < 0 && dy > 0) || (acc > 0 && dy < 0)) acc = 0f
                acc += dy
                if (acc < -24f) barHidden = true
                if (acc > 24f) barHidden = false
                return androidx.compose.ui.geometry.Offset.Zero
            }
        }
    }
    LaunchedEffect(tab, section) { barHidden = false }
    val me = cr.ticovibes.app.data.UserProfile(prefs.userId, prefs.userName, null, null, prefs.isAdmin, false, prefs.avatar.ifBlank { null })
    Box(Modifier.fillMaxSize().nestedScroll(scrollWatch)) {
        Column(Modifier.fillMaxSize()) {
            offlineBar()
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 12.dp, top = 10.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                val back = (tab == Tab.Biblioteca && section != null) || tab == Tab.Ajustes
                if (back) {
                    Box(Modifier.tvFocusable(RoundedCornerShape(20.dp)) { if (tab == Tab.Ajustes) onTab(Tab.Explorar) else section = null }.padding(6.dp)) {
                        Icon(Icons.Filled.ArrowBack, "Atrás")
                    }
                    Spacer(Modifier.width(6.dp))
                }
                Text(title, style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Black, modifier = Modifier.weight(1f))
                if (prefs.isLoggedIn && tab != Tab.Ajustes) {
                    Box(Modifier.tvFocusable(RoundedCornerShape(24.dp)) { onTab(Tab.Ajustes) }) { Avatar(me, api, 38.dp) }
                }
            }
            Box(Modifier.fillMaxSize().padding(horizontal = 10.dp)) { content() }
        }
        androidx.compose.animation.AnimatedVisibility(
            visible = !barHidden,
            enter = androidx.compose.animation.slideInVertically { it * 2 },
            exit = androidx.compose.animation.slideOutVertically { it * 2 },
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            Row(
                Modifier.padding(start = 14.dp, end = 14.dp, bottom = 14.dp).widthIn(max = 520.dp).fillMaxWidth()
                    .clip(RoundedCornerShape(32.dp)).background(Color(0xE6303038)).padding(5.dp),
            ) {
                listOf(Tab.Radio, Tab.Explorar, Tab.Biblioteca).forEach { t ->
                    val on = t == tab
                    Column(
                        Modifier.weight(1f).clip(RoundedCornerShape(26.dp)).background(if (on) Color.White.copy(alpha = 0.13f) else Color.Transparent)
                            .tvFocusable(RoundedCornerShape(26.dp), grow = 1f) { pick(t) }.padding(vertical = 7.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Icon(t.icon, null, tint = if (on) CR.Rojo else CR.Blanco, modifier = Modifier.size(24.dp))
                        Text(t.label, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = if (on) CR.Rojo else CR.Blanco)
                    }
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

/** Biblioteca: solo Música, Películas y Series, y lo agregado recientemente. */
@Composable
private fun LibraryHome(library: Library, videoLib: Library, api: Api, nav: Nav, onSection: (String) -> Unit) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            listOf(Triple("musica", "Música", Icons.Filled.MusicNote), Triple("peliculas", "Películas", Icons.Filled.Movie), Triple("series", "Series", Icons.Filled.Tv))
                .forEach { (k, label, icon) ->
                    Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { onSection(k) }.padding(horizontal = 8.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Icon(icon, null, tint = CR.Rojo, modifier = Modifier.size(26.dp))
                        Spacer(Modifier.width(16.dp))
                        Text(label, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                        Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2)
                    }
                    HorizontalDivider(color = CR.AzulPanel)
                }
        }
        val recentAlbums = library.albums.entries.sortedByDescending { e -> e.value.maxOf { it.mtime } }.take(20)
        val recentVideos = videoLib.recent.distinctBy { it.seriesKey ?: it.id }.take(20)
        if (recentAlbums.isNotEmpty() || recentVideos.isNotEmpty()) item {
            SectionTitle("Agregado recientemente")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(recentAlbums, key = { "a" + it.key }) { (folder, tracks) ->
                    MediaCard(albumTitle(folder, tracks), tracks.first().artistName(), api.posterUrl(tracks.first()), api, icon = Icons.Filled.Album, aspect = 1f) { nav.openAlbum(folder) }
                }
                items(recentVideos, key = { "v" + it.id }) { item ->
                    MediaCard(item.series ?: item.title, if (item.isEpisode) "Serie" else "Película", api.posterUrl(item), api) {
                        if (item.isEpisode) nav.openSeries(item.seriesKey!!) else nav.openMovie(item)
                    }
                }
            }
        }
    }
}

/** Películas o Series: Destacado, Continuar viendo, Agregado recientemente y todas, con su buscador. */
@Composable
private fun VideoSection(library: Library, api: Api, prefs: Prefs, refreshTick: Int, nav: Nav, series: Boolean) {
    var q by rememberSaveable(series) { mutableStateOf("") }
    val n = q.trim().lowercase()
    val movies = remember(library) { library.movies.sortedBy { it.title.lowercase() } }
    val shows = remember(library) { library.series.values.toList() }
    val continuing = remember(library, refreshTick) {
        prefs.continueWatching().mapNotNull { library.byId(it) }.filter { it.isEpisode == series }.distinctBy { it.seriesKey ?: it.id }.take(20)
    }
    LazyVerticalGrid(GridCells.Adaptive(150.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
            OutlinedTextField(q, { q = it }, placeholder = { Text(if (series) "Buscar series" else "Buscar películas") }, singleLine = true,
                leadingIcon = { Icon(Icons.Filled.Search, null) },
                trailingIcon = { if (q.isNotEmpty()) IconButton({ q = "" }) { Icon(Icons.Filled.Close, "Borrar") } },
                shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth().padding(6.dp))
        }
        if (n.isEmpty()) {
            val featured = if (series) shows.filter { it.backdrop != null }.ifEmpty { shows } else movies.filter { it.backdrop != null }.ifEmpty { movies }
            val pickIndex = (System.currentTimeMillis() / 86_400_000L).toInt()
            if (featured.isNotEmpty()) item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
                SectionTitle("Destacado")
                if (series) {
                    val s = featured[pickIndex % featured.size] as Show
                    FeaturedCard(s.name, listOfNotNull(s.year?.toString(), s.genres.take(2).joinToString(", ").ifBlank { null }).joinToString(" · "),
                        api.absolute(s.backdrop) ?: api.showPosterUrl(s.id), api) { nav.openSeries(s.id) }
                } else {
                    val m = featured[pickIndex % featured.size] as MediaItem
                    FeaturedCard(m.title, listOfNotNull(m.year?.toString(), m.genres.take(2).joinToString(", ").ifBlank { null }).joinToString(" · "),
                        api.absolute(m.backdrop) ?: api.posterUrl(m), api) { nav.openMovie(m) }
                }
            }
            if (continuing.isNotEmpty()) item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
                Column {
                    SectionTitle("Continuar viendo")
                    LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                        items(continuing, key = { "c" + it.id }) { item ->
                            MediaCard(item.series ?: item.title, item.episodeLabel() ?: item.year?.toString(), api.posterUrl(item), api,
                                progress = prefs.progress(item.id)) { nav.play(queueFor(library, item), queueFor(library, item).indexOf(item), true) }
                        }
                    }
                }
            }
            item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
                Column {
                    SectionTitle("Agregado recientemente")
                    LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                        if (series) items(shows.sortedByDescending { s -> s.episodes.maxOf { it.mtime } }.take(20), key = { "r" + it.id }) { s ->
                            MediaCard(s.name, s.year?.toString(), api.showPosterUrl(s.id), api) { nav.openSeries(s.id) }
                        } else items(movies.sortedByDescending { it.mtime }.take(20), key = { "r" + it.id }) { m ->
                            MediaCard(m.title, m.year?.toString(), api.posterUrl(m), api, progress = prefs.progress(m.id)) { nav.openMovie(m) }
                        }
                    }
                    SectionTitle(if (series) "Todas las series" else "Todas las películas")
                }
            }
        }
        if (series) {
            val list = shows.filter { n.isEmpty() || it.name.lowercase().contains(n) || it.episodes.any { e -> e.title.lowercase().contains(n) } }
            if (list.isEmpty()) item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
                Text(if (n.isEmpty()) "No hay series todavía." else "Nada coincide con “${q.trim()}”.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
            }
            items(list, key = { "s" + it.id }) { show ->
                val seasons = show.episodes.mapNotNull { it.season }.distinct().size
                MediaCard(show.name, if (seasons > 1) "$seasons temporadas" else "${show.episodes.size} episodios",
                    api.showPosterUrl(show.id), api, width = 170.dp) { nav.openSeries(show.id) }
            }
        } else {
            val list = movies.filter { n.isEmpty() || it.title.lowercase().contains(n) }
            if (list.isEmpty()) item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
                Text(if (n.isEmpty()) "No hay películas todavía." else "Nada coincide con “${q.trim()}”.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
            }
            items(list, key = { "m" + it.id }) { item ->
                MediaCard(item.title, item.year?.toString(), api.posterUrl(item), api, progress = prefs.progress(item.id), width = 170.dp) { nav.openMovie(item) }
            }
        }
    }
}

/** Tarjeta ancha de "Destacado" con la imagen de fondo y el título encima. */
@Composable
private fun FeaturedCard(title: String, sub: String, image: String?, api: Api, onClick: () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(6.dp).aspectRatio(16f / 9f).tvFocusable(RoundedCornerShape(12.dp), grow = 1.02f, onClick = onClick)) {
        Poster(title, image, api, Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Brush.verticalGradient(0.5f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.85f))))
        Column(Modifier.align(Alignment.BottomStart).padding(16.dp)) {
            Text(title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Black)
            if (sub.isNotBlank()) Text(sub, color = CR.Texto2)
        }
    }
}

/** Para "Continuar viendo": un episodio sigue con el resto de la serie. */
fun queueFor(library: Library, item: MediaItem): List<MediaItem> = when {
    item.isEpisode -> library.series[item.seriesKey]?.episodes ?: listOf(item)
    item.isAudio -> library.albums[item.folder] ?: listOf(item)
    else -> listOf(item)
}

@Composable
private fun EmptyText(text: String) {
    Box(Modifier.fillMaxSize().padding(24.dp), Alignment.Center) { Text(text, color = CR.Texto2) }
}

@Composable
private fun SettingsTab(
    library: Library?, api: Api, prefs: Prefs, onReload: () -> Unit, onChangeServer: () -> Unit,
    onDeviceName: (String) -> Unit, onTheme: (TicoPalette) -> Unit, onSwitchUser: () -> Unit,
    onCheckUpdate: () -> Unit = {},
) {
    var device by remember { mutableStateOf(prefs.deviceName) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(8.dp)) {
        if (prefs.isLoggedIn) {
            SectionTitle("Usuario")
            val ctx = androidx.compose.ui.platform.LocalContext.current
            val scope = rememberCoroutineScope()
            var avatar by remember { mutableStateOf(prefs.avatar) }
            var photoMsg by remember { mutableStateOf<String?>(null) }
            val me = cr.ticovibes.app.data.UserProfile(prefs.userId, prefs.userName, null, null, prefs.isAdmin, false, avatar.ifBlank { null })
            // Elegir foto de la galería (en Fire TV normalmente no hay galería: se cambia desde la web o el celular).
            val picker = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.GetContent()) { uri ->
                if (uri != null) scope.launch {
                    photoMsg = "Subiendo foto…"
                    runCatching { api.uploadAvatar(kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { cropAvatar(ctx, uri) }) }
                        .onSuccess { u -> avatar = u.avatar ?: ""; prefs.avatar = avatar; photoMsg = null }
                        .onFailure { photoMsg = "No se pudo subir la foto: ${it.message}" }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Avatar(me, api, 56.dp)
                Spacer(Modifier.width(14.dp))
                Text(prefs.userName + if (prefs.isAdmin) "  (administrador)" else "", Modifier.padding(end = 16.dp))
                TvButton("Cambiar de usuario", Icons.Filled.People, primary = false, onClick = onSwitchUser)
            }
            Spacer(Modifier.height(10.dp))
            Row {
                TvButton(if (avatar.isBlank()) "Poner foto" else "Cambiar foto", Icons.Filled.AddAPhoto, primary = false) { picker.launch("image/*") }
                if (avatar.isNotBlank()) {
                    Spacer(Modifier.width(12.dp))
                    TvButton("Quitar foto", Icons.Filled.Delete, primary = false) {
                        scope.launch { runCatching { api.deleteAvatar() }.onSuccess { avatar = ""; prefs.avatar = "" } }
                    }
                }
            }
            photoMsg?.let { Text(it, color = CR.Texto2) }
            if (prefs.isAdmin) LibrariesAdmin(api, onReload)
        }
        SectionTitle("Tema")
        Text("Cada usuario elige el suyo.", color = CR.Texto2)
        Spacer(Modifier.height(8.dp))
        ThemePicker(Themes.current.id, onTheme)
        SectionTitle("Servidor")
        Text(api.baseUrl)
        if (library != null) {
            Text("${library.movies.size} películas · ${library.series.size} series · ${library.music.size} canciones", color = CR.Texto2)
            library.scannedAt?.let { Text("Último escaneo: $it", color = CR.Texto2) }
            if (!library.ffmpeg) Text("El servidor no tiene ffmpeg: algunos MKV/AVI podrían no reproducirse.", color = CR.Dorado)
        }
        Spacer(Modifier.height(18.dp))
        // Las bibliotecas se agregan desde la web; el administrador las escanea aquí arriba, una por una.
        TvButton("Cambiar servidor", Icons.Filled.Dns, primary = false, onClick = onChangeServer)
        SectionTitle("Siri y Alexa")
        if (prefs.isLoggedIn) AlexaLink(api)
        Text("Ponle un nombre a este aparato (por ejemplo Sala o Cuarto) y di: \"Alexa, pídele a tico vibes que ponga Shrek en la Sala\".", color = CR.Texto2)
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(device, { device = it.take(40) }, label = { Text("Nombre de este aparato") }, singleLine = true,
                modifier = Modifier.widthIn(max = 320.dp))
            Spacer(Modifier.width(12.dp))
            TvButton(if (device.isBlank()) "Apagar" else "Guardar", Icons.Filled.RecordVoiceOver, primary = false) { onDeviceName(device.trim()) }
        }
        Spacer(Modifier.height(24.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("TicoVibes ${cr.ticovibes.app.Updater.currentName} · Hecho con orgullo tico 🇨🇷", color = CR.Texto2, modifier = Modifier.padding(end = 16.dp))
            TvButton("Buscar actualización", Icons.Filled.SystemUpdate, primary = false, onClick = onCheckUpdate)
        }
    }
}

/**
 * Solo el administrador: cada biblioteca del servidor con su botón "Escanear", para que TicoVibes
 * vuelva a leer sus carpetas. Pregunta cada 2 segundos hasta que termina y luego recarga todo.
 */
@Composable
private fun LibrariesAdmin(api: Api, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var libs by remember { mutableStateOf<List<Api.AdminLibrary>?>(null) }
    var current by remember { mutableStateOf<String?>(null) } // nombre de la que se está escaneando
    var waiting by remember { mutableStateOf(setOf<String>()) } // ids tocados que esperan su turno
    var msg by remember { mutableStateOf<String?>(null) }
    var following by remember { mutableStateOf(false) }

    suspend fun follow() {
        if (following) return
        following = true
        try {
            var misses = 0
            while (true) {
                val r = runCatching { api.adminLibraries() }.getOrNull()
                if (r == null) {
                    if (++misses >= 5) { msg = "Se perdió la conexión con el servidor."; waiting = emptySet(); current = null; return }
                } else {
                    misses = 0
                    libs = r.libraries
                    current = if (r.scanning) r.scanningName else null
                    r.libraries.firstOrNull { it.name == current }?.let { waiting = waiting - it.id }
                    if (!r.scanning) { waiting = emptySet(); break }
                }
                kotlinx.coroutines.delay(2000)
            }
            onDone() // que aparezca lo nuevo en Películas, Series y Música
        } finally { following = false }
    }

    LaunchedEffect(Unit) {
        runCatching { api.adminLibraries() }
            .onSuccess { r -> libs = r.libraries; current = if (r.scanning) r.scanningName else null; if (r.scanning) follow() }
            .onFailure { msg = "No se pudieron leer las bibliotecas: ${it.message}" }
    }

    SectionTitle("Bibliotecas")
    Text("Escanear vuelve a leer las carpetas de esa biblioteca en el servidor, para que aparezca lo que agregaste o se quite lo que borraste.", color = CR.Texto2)
    Spacer(Modifier.height(8.dp))
    val list = libs
    if (list == null && msg == null) Text("Revisando…", color = CR.Texto2)
    if (list != null && list.isEmpty()) Text("Todavía no hay bibliotecas. Se agregan desde la página web del servidor, en Bibliotecas.", color = CR.Texto2)
    list?.forEach { lib ->
        val n = lib.count
        val detail = when {
            current == lib.name -> "Escaneando…"
            lib.type == "shows" -> "${lib.shows} series · $n episodios"
            lib.type == "music" -> if (n == 1) "1 canción" else "$n canciones"
            lib.type == "movies" -> if (n == 1) "1 película" else "$n películas"
            else -> lib.typeLabel
        }
        Row(Modifier.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.widthIn(min = 200.dp).padding(end = 16.dp)) {
                Text(lib.name, fontWeight = FontWeight.SemiBold)
                Text(detail, color = CR.Texto2)
            }
            when {
                current == lib.name -> CircularProgressIndicator(color = CR.Dorado, modifier = Modifier.size(28.dp))
                lib.id in waiting -> Text("En espera", color = CR.Texto2)
                else -> TvButton("Escanear", Icons.Filled.Refresh, primary = false) {
                    waiting = waiting + lib.id
                    scope.launch {
                        runCatching { api.scanLibrary(lib.id) }
                            .onSuccess { msg = null; follow() }
                            .onFailure { waiting = waiting - lib.id; msg = "No se pudo escanear: ${it.message}" }
                    }
                }
            }
        }
    }
    msg?.let { Text(it, color = CR.Dorado) }
}

/** Alexa: dice si este perfil ya tiene un Echo vinculado y, si no, cómo vincularlo con un código. */
@Composable
private fun AlexaLink(api: Api) {
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf<Api.AlexaStatus?>(null) }
    var code by remember { mutableStateOf<String?>(null) }
    var msg by remember { mutableStateOf<String?>(null) }
    fun load() = scope.launch {
        runCatching { api.alexaStatus() }.onSuccess { s ->
            if ((status?.linked ?: 0) < s.linked) code = null
            status = s
        }
    }
    LaunchedEffect(Unit) { load() }
    val s = status ?: return
    if (!s.enabled) return
    if (s.linked > 0) {
        Text(if (s.linked == 1) "✓ Tienes un Echo vinculado a tu perfil." else "✓ Tienes ${s.linked} Echo vinculados a tu perfil.", fontWeight = FontWeight.Bold)
        Text("Cuando le pides una serie a Alexa, sigue donde tú ibas.", color = CR.Texto2)
    } else {
        Text("Ningún Echo usa tu perfil todavía. Para vincularlo:", fontWeight = FontWeight.Bold)
        Text("1. Toca \"Sacar código\".\n2. Dile a tu Echo: \"Alexa, pídele a tico vibes vincular el código …\"\n3. El código sirve 10 minutos y una sola vez.", color = CR.Texto2)
    }
    code?.let {
        Spacer(Modifier.height(8.dp))
        Text(it.toList().joinToString(" "), style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.Bold)
        Text("\"Alexa, pídele a tico vibes vincular el código $it\"", fontWeight = FontWeight.SemiBold)
    }
    Spacer(Modifier.height(8.dp))
    Row {
        TvButton(if (s.linked > 0) "Vincular otro Echo" else "Sacar código", Icons.Filled.RecordVoiceOver, primary = s.linked == 0) {
            scope.launch { runCatching { api.alexaCode() }.onSuccess { code = it.code; msg = null }.onFailure { msg = "No se pudo: ${it.message}" } }
        }
        if (code != null) {
            Spacer(Modifier.width(12.dp))
            TvButton("Ya se lo dije: revisar", Icons.Filled.Refresh, primary = false) { load() }
        }
        if (s.linked > 0) {
            Spacer(Modifier.width(12.dp))
            TvButton("Desvincular", Icons.Filled.Delete, primary = false) {
                scope.launch { runCatching { api.alexaUnlink() }.onSuccess { status = it.copy(enabled = true); code = null } }
            }
        }
    }
    msg?.let { Text(it, color = CR.Dorado) }
    Spacer(Modifier.height(14.dp))
}

// ---------- Detalle ----------

@Composable
fun MovieScreen(item: MediaItem, api: Api, prefs: Prefs, refreshTick: Int, isTv: Boolean, nav: Nav) {
    val pos = remember(item.id, refreshTick) { prefs.position(item.id) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(item.id) { if (isTv) runCatching { focus.requestFocus() } }
    Backdrop(api.absolute(item.backdrop), api)
    BoxWithConstraints(Modifier.fillMaxSize().padding(20.dp)) {
        val wide = maxWidth > 600.dp
        val info: @Composable ColumnScope.() -> Unit = {
            Text(item.title, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Text(listOfNotNull(item.year?.toString(), item.rating?.let { "★ %.1f".format(it) },
                item.durationSec.takeIf { it > 0 }?.let { "${it / 60} min" }, item.ext.uppercase(), formatSize(item.size)).joinToString("  ·  "), color = CR.Texto2)
            if (item.genres.isNotEmpty()) Text(item.genres.joinToString(", "), color = CR.Dorado, style = MaterialTheme.typography.bodyMedium)
            Text(item.folder, color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            item.overview?.let { Spacer(Modifier.height(12.dp)); Text(it) }
            Spacer(Modifier.height(22.dp))
            Row {
                if (pos > 0) {
                    TvButton("Seguir desde ${formatTime(pos)}", Icons.Filled.PlayArrow, modifier = Modifier.focusRequester(focus)) {
                        nav.play(listOf(item), 0, true)
                    }
                    Spacer(Modifier.width(12.dp))
                    TvButton("Desde el principio", Icons.Filled.Replay, primary = false) { nav.play(listOf(item), 0, false) }
                    Spacer(Modifier.width(12.dp))
                    DownloadButton(item, nav)
                } else {
                    TvButton("Reproducir", Icons.Filled.PlayArrow, modifier = Modifier.focusRequester(focus)) { nav.play(listOf(item), 0, false) }
                    Spacer(Modifier.width(12.dp))
                    DownloadButton(item, nav)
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
fun SeriesScreen(show: Show, api: Api, prefs: Prefs, refreshTick: Int, isTv: Boolean, nav: Nav) {
    val name = show.name
    val episodes = show.episodes
    val seasons = remember(episodes) { episodes.map { it.season ?: 0 }.distinct().sorted() }
    // Arranca en la temporada del próximo episodio por ver.
    val next = remember(episodes, refreshTick) {
        episodes.firstOrNull { prefs.position(it.id) > 0 } ?: episodes.firstOrNull { !prefs.isWatched(it.id) } ?: episodes.first()
    }
    var season by remember(name) { mutableIntStateOf(next.season ?: 0) }
    val shown = episodes.filter { (it.season ?: 0) == season }
    val focus = remember { FocusRequester() }
    LaunchedEffect(name) { if (isTv) runCatching { focus.requestFocus() } }

    Backdrop(api.absolute(show.backdrop), api)
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 16.dp), contentPadding = PaddingValues(bottom = 32.dp)) {
        item {
            Text(name, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 16.dp))
            Text(listOfNotNull(show.year?.toString(), show.rating?.let { "★ %.1f".format(it) }, "${episodes.size} episodios").joinToString("  ·  "), color = CR.Texto2)
            if (show.genres.isNotEmpty()) Text(show.genres.joinToString(", "), color = CR.Dorado)
            show.plot?.let { Spacer(Modifier.height(8.dp)); Text(it, maxLines = 4) }
            Spacer(Modifier.height(14.dp))
            val label = next.episodeLabel()?.let { "Ver $it" } ?: "Reproducir"
            TvButton(if (prefs.position(next.id) > 0) "Continuar ${next.episodeLabel() ?: ""}" else label, Icons.Filled.PlayArrow,
                modifier = Modifier.focusRequester(focus)) { nav.play(episodes, episodes.indexOf(next), true) }
            if (seasons.size > 1) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 14.dp)) {
                    seasons.forEach { s ->
                        UnderlineTab(if (s == 0) "Otros" else "Temporada $s", s == season) { season = s }
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
            val pending = shown.filter { e -> cr.ticovibes.app.Downloads.list.none { it.id == e.id && it.state != "error" } }
            if (pending.isNotEmpty() && !isTv) {
                TvButton(if (seasons.size > 1) "Descargar temporada" else "Descargar todo", Icons.Filled.Download, primary = false) { nav.download(pending) }
                Spacer(Modifier.height(10.dp))
            }
        }
        itemsIndexed(shown, key = { _, it -> it.id }) { _, ep ->
            ListRow(ep.title, listOfNotNull(ep.durationSec.takeIf { it > 0 }?.let { "${it / 60} min" }, formatSize(ep.size)).joinToString(" · "),
                ep.episodeLabel(), prefs.progress(ep.id), prefs.isWatched(ep.id), trailing = { DownloadIcon(ep, nav) }) {
                nav.play(episodes, episodes.indexOf(ep), true)
            }
        }
    }
}

/** Imagen de fondo (TMDB) atenuada hacia el azul de la noche, detrás del detalle. */
@Composable
fun Backdrop(url: String?, api: Api) {
    if (url == null) return
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val req = remember(url) {
        coil.request.ImageRequest.Builder(ctx).data(url).crossfade(true).apply { api.headers.forEach { (k, v) -> addHeader(k, v) } }.build()
    }
    Box(Modifier.fillMaxSize()) {
        coil.compose.AsyncImage(req, null, contentScale = androidx.compose.ui.layout.ContentScale.Crop,
            modifier = Modifier.fillMaxWidth().fillMaxHeight(0.7f))
        Box(Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Brush.verticalGradient(
            0f to CR.AzulNoche.copy(alpha = 0.55f), 0.55f to CR.AzulNoche.copy(alpha = 0.9f), 0.7f to CR.AzulNoche)))
    }
}
