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

enum class Tab(val label: String, val icon: ImageVector) {
    Inicio("Inicio", Icons.Filled.Home),
    Peliculas("Películas", Icons.Filled.Movie),
    Series("Series", Icons.Filled.Tv),
    Musica("Música", Icons.Filled.MusicNote),
    Radio("Radio", Icons.Filled.Radio),
    Buscar("Buscar", Icons.Filled.Search),
    Descargas("Descargas", Icons.Filled.DownloadForOffline),
    Ajustes("Ajustes", Icons.Filled.Settings),
}

/** Acciones que las pantallas piden a la actividad. */
interface Nav {
    fun openMovie(item: MediaItem)
    fun openSeries(key: String)
    fun openAlbum(folder: String)
    fun openArtist(name: String)
    fun play(queue: List<MediaItem>, index: Int, resume: Boolean)
    /** Descargar para ver sin conexión (en video pregunta la calidad). */
    fun download(items: List<MediaItem>)
    fun retry(d: cr.ticovibes.app.Download)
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
    onRescan: () -> Unit,
    onChangeServer: () -> Unit,
    onDeviceName: (String) -> Unit,
    onTheme: (TicoPalette) -> Unit,
    onSwitchUser: () -> Unit,
    offline: Boolean = false,
    onCheckUpdate: () -> Unit = {},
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
                    UnderlineTab(
                        t.label, selected, t.icon,
                        if (i == 0) Modifier.focusRequester(firstTab) else Modifier,
                    ) { onTab(t) }
                }
            }
        }

        if (offline) {
            Row(Modifier.fillMaxWidth().background(CR.AzulPanel).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.CloudOff, null, tint = CR.Texto2, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Sin conexión: solo se ven tus descargas.", color = CR.Texto2, modifier = Modifier.weight(1f))
                TvButton("Reintentar", Icons.Filled.Refresh, primary = false, onClick = onReload)
            }
        }
        if (!offline && Route.away) {
            Row(Modifier.fillMaxWidth().background(CR.AzulPanel).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.MusicNote, null, tint = CR.Texto2, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Fuera de casa: solo música. Las películas y series se ven en casa.", color = CR.Texto2, modifier = Modifier.weight(1f))
            }
        }
        Box(Modifier.fillMaxSize().padding(horizontal = 10.dp)) {
            when {
                tab == Tab.Ajustes -> SettingsTab(library, api, prefs, onRescan, onChangeServer, onDeviceName, onTheme, onSwitchUser, onCheckUpdate)
                library == null && loading -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
                library == null -> ErrorBox(error ?: "No se pudo cargar la biblioteca", onReload)
                else -> when (tab) {
                    Tab.Inicio -> HomeTab(library, api, prefs, refreshTick, nav)
                    Tab.Peliculas -> MovieGrid(library.movies.sortedBy { it.title.lowercase() }, api, prefs, nav)
                    Tab.Series -> SeriesGrid(library, api, nav)
                    Tab.Musica -> MusicTab(library, api, nav, prefs.isAdmin)
                    Tab.Radio -> RadioTab(api)
                    Tab.Buscar -> SearchTab(library, api, nav)
                    Tab.Descargas -> DownloadsTab(api, nav) { d ->
                        val item = library.byId(d.id) ?: MediaItem.fromJson(d.item)
                        val q = queueFor(library, item).filter { x -> cr.ticovibes.app.Downloads.localFile(x.id) != null }.ifEmpty { listOf(item) }
                        nav.play(q, q.indexOf(item).coerceAtLeast(0), true)
                    }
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
                        if (item.isEpisode) nav.openSeries(item.seriesKey!!) else nav.openMovie(item)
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
                items(library.series.values.take(30), key = { "s" + it.id }) { show ->
                    MediaCard(show.name, "${show.episodes.size} episodios", api.showPosterUrl(show.id), api) { nav.openSeries(show.id) }
                }
            }
        }
        if (library.albums.isNotEmpty()) item {
            SectionTitle("Música")
            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                items(library.albums.entries.take(30).toList(), key = { "a" + it.key }) { (folder, tracks) ->
                    MediaCard(tracks.first().album ?: folder.substringAfterLast(" / "), tracks.first().artist ?: "${tracks.size} canciones",
                        api.posterUrl(tracks.first()), api, icon = Icons.Filled.Album, aspect = 1f) { nav.openAlbum(folder) }
                }
            }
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
        items(library.series.values.toList(), key = { it.id }) { show ->
            val seasons = show.episodes.mapNotNull { it.season }.distinct().size
            MediaCard(show.name, if (seasons > 1) "$seasons temporadas" else "${show.episodes.size} episodios",
                api.showPosterUrl(show.id), api, width = 170.dp) { nav.openSeries(show.id) }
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
                || (it.artist?.lowercase()?.contains(n) == true) || (it.album?.lowercase()?.contains(n) == true)
        }.take(100)
    }
    Column(Modifier.fillMaxSize()) {
        OutlinedTextField(q, { q = it }, label = { Text("Buscar películas, series o canciones") }, singleLine = true,
            leadingIcon = { Icon(Icons.Filled.Search, null) }, modifier = Modifier.fillMaxWidth().padding(6.dp))
        LazyColumn(contentPadding = PaddingValues(bottom = 32.dp)) {
            items(results, key = { it.id }) { item ->
                ListRow(item.title, item.series ?: item.folder, if (item.isAudio) "♪" else item.episodeLabel()) {
                    when {
                        item.isEpisode -> nav.openSeries(item.seriesKey!!)
                        item.isAudio -> nav.openAlbum(item.folder)
                        else -> nav.openMovie(item)
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsTab(
    library: Library?, api: Api, prefs: Prefs, onRescan: () -> Unit, onChangeServer: () -> Unit,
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
        Row {
            TvButton("Escanear biblioteca", Icons.Filled.Refresh, onClick = onRescan)
            Spacer(Modifier.width(12.dp))
            TvButton("Cambiar servidor", Icons.Filled.Dns, primary = false, onClick = onChangeServer)
        }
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
                    TvButton("Continuar desde ${formatTime(pos)}", Icons.Filled.PlayArrow, modifier = Modifier.focusRequester(focus)) {
                        nav.play(listOf(item), 0, true)
                    }
                    Spacer(Modifier.width(12.dp))
                    TvButton("Desde el inicio", Icons.Filled.Replay, primary = false) { nav.play(listOf(item), 0, false) }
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
            if (pending.isNotEmpty()) {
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
