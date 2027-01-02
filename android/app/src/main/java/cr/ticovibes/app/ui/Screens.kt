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
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.catalogDetail
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.Route
import cr.ticovibes.app.data.Show
import kotlinx.coroutines.launch

/**
 * Barra del celular y la tablet: TV (películas y series estilo Netflix), En vivo (TV y radio) y Música (con lo de Explorar
 * adentro). Pedido de Hernan, 2026-12-12; igual que el iPhone. La tele usa TvHome, estilo Netflix.
 */
enum class Tab(val label: String, val icon: ImageVector) {
    Tv("TV", Icons.Filled.Tv),
    Radio("En vivo", Icons.Filled.Radio), // TV en vivo + radio (antes «Radio», Hernan 2026-12-12)
    Musica("Música", Icons.Filled.LibraryMusic),
    Ajustes("Ajustes", Icons.Filled.Settings),
    // Feed vertical de clips: solo si la persona lo enciende en su perfil (igual que en el iPhone).
    Clips("Clips", Icons.Filled.Slideshow),
}

/** ¿Es la tele (Fire TV / Android TV)? Allí no se descarga nada. */
object Device { var isTv = false }

/** Acciones que las pantallas piden a la actividad. */
interface Nav {
    fun openMovie(item: MediaItem)
    fun openSeries(key: String)
    fun openAlbum(folder: String)
    fun openArtist(name: String)
    fun openPlaylist(id: String) {}
    /** Las canciones de un género («Géneros por descubrir»). */
    fun openGenre(name: String) {}
    fun openDownloads()
    fun play(queue: List<MediaItem>, index: Int, resume: Boolean)
    /** Aleatorio de toda la biblioteca de música: no se detiene, al acabarse vuelve a mezclar. */
    fun shuffleAll(items: List<MediaItem>) { play(items.shuffled(), 0, false) }
    /** Descargar para ver sin conexión (en video pregunta la calidad). */
    fun download(items: List<MediaItem>)
    fun retry(d: cr.ticovibes.app.Download)
    /** Tu año en TicoVibes (resumen anual). */
    fun openResumen() {}
    /** Fotos familiares y el asistente con IA (IaServiciosUi.kt). */
    fun openFotos() {}
    fun openAsistente() {}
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
        Text(text, fontWeight = FontWeight.Bold, color = c, maxLines = 1, softWrap = false)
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
    // Música → Playlists, Artistas, Álbumes… (con "atrás" para volver a la lista).
    var section by rememberSaveable { mutableStateOf<String?>(null) }
    BackHandler(enabled = tab == Tab.Musica && section != null) { section = musicaSectionParent(section) }
    val pick: (Tab) -> Unit = { t -> if (t == tab && t == Tab.Musica) section = null; onTab(t) }
    // Fuera de casa no llegan películas ni series: solo se ven las descargadas en este aparato (sin avisos).
    val videoLib = remember(library, Route.away, cr.ticovibes.app.Downloads.list.size) {
        if (library != null && Route.away && !offline) cr.ticovibes.app.Downloads.offlineLibrary(prefs.userId) else library
    }
    val title = when (tab) {
        Tab.Musica -> PHONE_MUSIC.firstOrNull { it.first == section }?.second ?: musicaSectionTitle(section) ?: "Música"
        Tab.Ajustes -> "Perfil"
        else -> tab.label
    }
    val content: @Composable () -> Unit = {
        when {
            tab == Tab.Ajustes -> SettingsTab(library, api, prefs, onReload, onChangeServer, onDeviceName, onTheme, onSwitchUser, onCheckUpdate)
            tab == Tab.Radio -> RadioTab(api)
            tab == Tab.Clips -> ClipsFeed(api, library, nav)
            library == null && loading -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
            library == null -> ErrorBox(error ?: "No se pudo cargar la biblioteca", onReload)
            tab == Tab.Tv -> PhoneTvTab(videoLib ?: library, api, prefs, refreshTick, nav, offline)
            else -> PhoneMusic(library, videoLib ?: library, api, prefs, nav, prefs.isAdmin, mySongs, onMyMusic, section, offline = offline) { section = it }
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
        // Tele: diseño tipo Netflix, distinto del celular (pedido de Hernan, 2026-12-12). Ver TvHome.kt.
        TvHome(library, videoLib, loading, error, api, prefs, refreshTick, nav, offlineBar, onReload,
            settings = { SettingsTab(library, api, prefs, onReload, onChangeServer, onDeviceName, onTheme, onSwitchUser, onCheckUpdate) },
            music = { if (library != null) MusicTab(library, api, nav, prefs.isAdmin, mySongs, onMyMusic) }, offline = offline)
        return
    }

    // Celular y tablet: título grande con la foto del perfil arriba a la derecha y la barra flotante abajo,
    // que se queda a la vista al bajar y solo se esconde al llegar al fondo de la página (como en el iPhone).
    val barHidden = BottomUi.atBottom
    LaunchedEffect(tab, section) { BottomUi.atBottom = false }
    val me = cr.ticovibes.app.data.UserProfile(prefs.userId, prefs.userName, null, null, prefs.isAdmin, false, prefs.avatar.ifBlank { null })
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            offlineBar()
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 12.dp, top = 10.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                val back = (tab == Tab.Musica && section != null) || tab == Tab.Ajustes
                if (back) {
                    Box(Modifier.tvFocusable(RoundedCornerShape(20.dp)) { if (tab == Tab.Ajustes) onTab(Tab.Musica) else section = musicaSectionParent(section) }.padding(6.dp)) {
                        Icon(Icons.Filled.ArrowBack, "Atrás")
                    }
                    Spacer(Modifier.width(6.dp))
                }
                Text(title, style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Black, modifier = Modifier.weight(1f))
                if (prefs.isLoggedIn && tab != Tab.Ajustes && cr.ticovibes.app.IaExtras.f.asistente) {
                    // Asistente con IA (solo si el administrador lo configuró), igual que en el iPhone.
                    Box(Modifier.tvFocusable(RoundedCornerShape(20.dp)) { nav.openAsistente() }.padding(8.dp)) {
                        Icon(Icons.Filled.Forum, "Asistente")
                    }
                    Spacer(Modifier.width(4.dp))
                }
                if (prefs.isLoggedIn) JamHeaderButton()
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
                val clips = prefs.videoPrefs.clipsFeed && !Route.away
                (if (clips) listOf(Tab.Tv, Tab.Radio, Tab.Clips, Tab.Musica) else listOf(Tab.Tv, Tab.Radio, Tab.Musica)).forEach { t ->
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

/** Para "Continuar viendo": un episodio sigue con el resto de la serie. */
fun queueFor(library: Library, item: MediaItem): List<MediaItem> = when {
    item.isEpisode -> library.show(item.seriesKey)?.episodes?.takeIf { eps -> eps.any { it.id == item.id } } ?: listOf(item)
    item.isAudio -> library.albums[item.folder] ?: listOf(item)
    else -> listOf(item)
}

@Composable
private fun EmptyText(text: String) {
    Box(Modifier.fillMaxSize().padding(24.dp), Alignment.Center) { Text(text, color = CR.Texto2) }
}

@Composable
internal fun SettingsTab(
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
                TvButton("Cerrar sesión", Icons.Filled.People, primary = false, onClick = onSwitchUser)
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
            // Aprobar el código que muestra una tele (Fire TV o la web en la tele) para que quede con esta sesión.
            if (!Device.isTv) { Spacer(Modifier.height(14.dp)); TvApproveCard(api) }
            if (prefs.isAdmin) LibrariesAdmin(api, onReload)
            SectionTitle("Amigos")
            FriendsSection(api)
        }
        SectionTitle("Tema")
        Text("Cada usuario elige el suyo.", color = CR.Texto2)
        Spacer(Modifier.height(8.dp))
        ThemePicker(Themes.current.id, onTheme)
        SectionTitle("Servidor")
        Text(api.baseUrl)
        if (library != null) {
            val (movies, series, songs) = library.catalogCounts ?: Triple(library.movies.size, library.series.size, library.music.size)
            Text("$movies películas · $series series · $songs canciones", color = CR.Texto2)
            library.scannedAt?.let { Text("Último escaneo: $it", color = CR.Texto2) }
            if (!library.ffmpeg) Text("El servidor no tiene ffmpeg: algunos MKV/AVI podrían no reproducirse.", color = CR.Dorado)
        }
        Spacer(Modifier.height(18.dp))
        // Las bibliotecas se agregan desde la web; el administrador las escanea aquí arriba, una por una.
        TvButton("Cambiar servidor", Icons.Filled.Dns, primary = false, onClick = onChangeServer)
        if (prefs.isLoggedIn) {
            SectionTitle("Películas y series")
            Box(Modifier.widthIn(max = 560.dp).padding(horizontal = 6.dp)) { VideoSettings(api, prefs) }
        }
        if (prefs.isLoggedIn && !Device.isTv) {
            SectionTitle("Avisos")
            Box(Modifier.widthIn(max = 560.dp).padding(horizontal = 6.dp)) { AvisosSettings(api) }
        }
        if (prefs.isLoggedIn && !Route.away) {
            SectionTitle("Mis aparatos")
            Box(Modifier.widthIn(max = 560.dp).padding(horizontal = 6.dp)) { DevicesSettings(api) }
        }
        if (prefs.isLoggedIn) {
            SectionTitle("Locutor de radio")
            Box(Modifier.widthIn(max = 560.dp).padding(horizontal = 6.dp)) { LocutorSettings(api) }
        }
        SectionTitle("Sonido")
        Box(Modifier.widthIn(max = 560.dp).padding(horizontal = 6.dp)) { SoundSettings() }
        if (prefs.isLoggedIn) {
            SectionTitle("Last.fm y ListenBrainz")
            Box(Modifier.widthIn(max = 560.dp).padding(horizontal = 6.dp)) { ScrobbleSettings(api) }
        }
        SectionTitle("Siri y Alexa")
        if (prefs.isLoggedIn) AlexaLink(api)
        Text("Ponle un nombre a este aparato (por ejemplo Sala o Cuarto) y di: \"Alexa, pídele a tico vibes que ponga Shrek en la Sala\".", color = CR.Texto2)
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(device, { device = it.take(40) }, label = { Text("Nombre de este aparato") }, singleLine = true, keyboardActions = closeKeyboard(),
                modifier = Modifier.widthIn(max = 320.dp).tvTypeOnClick())
            Spacer(Modifier.width(12.dp))
            TvButton(if (device.isBlank()) "Apagar" else "Guardar", Icons.Filled.RecordVoiceOver, primary = false) { onDeviceName(device.trim()) }
        }
        Spacer(Modifier.height(24.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("TicoVibes ${cr.ticovibes.app.Updater.currentName} · Hecho con orgullo tico 🇨🇷", color = CR.Texto2, modifier = Modifier.padding(end = 16.dp))
            TvButton("Buscar actualización", Icons.Filled.SystemUpdate, primary = false, onClick = onCheckUpdate)
            if (Device.isTv) { Spacer(Modifier.width(12.dp)); LogButton(api, prefs) }
        }
        // En el celular va debajo (al lado no cabe): aquí se ve por qué se cortó la música.
        if (!Device.isTv) { Spacer(Modifier.height(12.dp)); LogButton(api, prefs) }
    }
}

@Composable
private fun LogButton(api: Api, prefs: cr.ticovibes.app.data.Prefs) {
    var showLog by remember { mutableStateOf(false) }
    TvButton("Registro de fallas", Icons.Filled.BugReport, primary = false) { showLog = true }
    if (showLog) LogDialog(api, prefs) { showLog = false }
}

/** Registro de fallas: lo último que anotó la app (cortes de música, tráileres, video, cierres) y botón para mandarlo al servidor. */
@Composable
private fun LogDialog(api: Api, prefs: cr.ticovibes.app.data.Prefs, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf(cr.ticovibes.app.Diag.text()) }
    var status by remember { mutableStateOf("") }
    val header = "TicoVibes ${cr.ticovibes.app.Updater.currentName} · ${cr.ticovibes.app.Diag.device()} · WebView ${cr.ticovibes.app.Diag.webViewVersion()}"
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Registro de fallas") },
        text = {
            Column(if (Device.isTv) Modifier else Modifier.verticalScroll(rememberScrollState())) {
                Text(header, color = CR.Texto2, fontSize = 12.sp)
                Spacer(Modifier.height(6.dp))
                // En la tele no se puede desplazar texto con facilidad: se muestran las últimas 40 líneas.
                Text(text.lines().takeLast(40).joinToString("\n").ifBlank { "Todavía no hay nada anotado." },
                    fontSize = 11.sp, lineHeight = 13.sp, fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace)
                if (status.isNotBlank()) Text(status, color = CR.Dorado, modifier = Modifier.padding(top = 6.dp))
            }
        },
        confirmButton = {
            TvButton("Enviar al servidor", Icons.Filled.CloudUpload) {
                status = "Enviando…"
                scope.launch {
                    status = runCatching {
                        api.sendLog(prefs.deviceName.ifBlank { android.os.Build.MODEL }, cr.ticovibes.app.Updater.currentName, header + "\n" + cr.ticovibes.app.Diag.text())
                    }.fold({ "✓ Enviado. Se ve en la página web: ⚙ → Registro de fallas de las apps." }, { "⚠ No se pudo enviar: ${it.message}" })
                }
            }
        },
        dismissButton = {
            Row {
                TvButton("Borrar", Icons.Filled.Delete, primary = false) { cr.ticovibes.app.Diag.clear(); text = "" }
                Spacer(Modifier.width(8.dp))
                TvButton("Cerrar", Icons.Filled.Close, primary = false, onClick = onClose)
            }
        },
    )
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

/** Avisos al celular: qué quiere recibir esta persona y los últimos que le llegaron. Igual en el iPhone. */
@Composable
private fun AvisosSettings(api: Api) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var prefs by remember { mutableStateOf<Api.AvisoPrefs?>(null) }
    var recent by remember { mutableStateOf<List<Api.Aviso>>(emptyList()) }
    var msg by remember { mutableStateOf<String?>(null) }
    var hidden by remember { mutableStateOf(false) }
    var allowed by remember { mutableStateOf(cr.ticovibes.app.Avisos.allowed(ctx)) }
    fun load() = scope.launch {
        allowed = cr.ticovibes.app.Avisos.allowed(ctx)
        runCatching { api.avisos() }
            .onSuccess { b -> prefs = b.prefs; recent = b.avisos.sortedByDescending { it.at } }
            .onFailure { if (it is cr.ticovibes.app.data.NotFoundException) hidden = true else msg = "No se pudo revisar los avisos." }
    }
    LaunchedEffect(Unit) { load() }
    if (hidden) return
    Column {
        val p = prefs
        if (p == null) { Text(msg ?: "Revisando…", color = CR.Texto2); return@Column }
        fun save(next: Api.AvisoPrefs) {
            prefs = next
            scope.launch { runCatching { api.saveAvisoPrefs(next) }.onSuccess { prefs = it } }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Cuando llega algo que pedí", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            Switch(p.pedidos, { save(p.copy(pedidos = it)) }, colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Episodios nuevos de mis series", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            Switch(p.episodios, { save(p.copy(episodios = it)) }, colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
        }
        Text("Te avisa cuando llega algo que pediste o sale un episodio nuevo de una serie que estás viendo o que te gusta.",
            style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        if (!allowed) {
            Spacer(Modifier.height(8.dp))
            Text("Los avisos están apagados para TicoVibes en este aparato.", color = CR.Texto2)
            TvButton("Abrir ajustes", Icons.Filled.Settings, primary = false) {
                val i = android.content.Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                runCatching { ctx.startActivity(i) }
            }
        }
        Spacer(Modifier.height(8.dp))
        TvButton("Mandarme un aviso de prueba", Icons.Filled.Notifications, primary = false) {
            scope.launch {
                runCatching { api.testAviso() }
                    .onSuccess { msg = "Listo: te debería llegar en unos segundos."; cr.ticovibes.app.Avisos.check(ctx); load() }
                    .onFailure { msg = "No se pudo: ${it.message}" }
            }
        }
        msg?.let { Text(it, color = CR.Texto2) }
        recent.take(5).forEach { a ->
            Spacer(Modifier.height(8.dp))
            Text(a.title, fontWeight = FontWeight.SemiBold)
            Text(a.body, style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            Text(android.text.format.DateUtils.getRelativeTimeSpanString(a.at).toString(), style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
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
fun MovieScreen(item: MediaItem, api: Api, prefs: Prefs, refreshTick: Int, isTv: Boolean, nav: Nav, lib: Library? = null) {
    val openTrailer = rememberTrailerOpener(api)
    LaunchedEffect(api.baseUrl, api.authHeader) { Descubrir.load(api) }
    val pos = remember(item.id, refreshTick) { prefs.position(item.id) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(item.id) { if (isTv) runCatching { focus.requestFocus() } }
    // ¿Está en «Continuar viendo»? (se puede quitar sin perder el minuto)
    val inContinue = remember(item.id, refreshTick) { pos > 0 && prefs.continueWatching().any { it in lib?.versionIds(item.id).orEmpty() + item.id } }
    Backdrop(api.absolute(item.backdrop), api)
    BoxWithConstraints(Modifier.fillMaxSize().padding(20.dp)) {
        val wide = maxWidth > 600.dp
        val info: @Composable ColumnScope.() -> Unit = {
            Text(item.title, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Text(listOfNotNull(item.year?.toString(), ageLabel(item.age), ratingsText(item.rating, item.familyPct),
                item.durationSec.takeIf { it > 0 }?.let { "${it / 60} min" }, item.ext.uppercase(), formatSize(item.size)).joinToString("  ·  "), color = CR.Texto2)
            BadgeStrip(item.badges, Modifier.padding(top = 4.dp), short = false)
            if (item.genres.isNotEmpty()) Text(item.genres.joinToString(", "), color = CR.Dorado, style = MaterialTheme.typography.bodyMedium)
            Text(item.folder, color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            MovieVersionPicker(item, prefs)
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
            if (!isTv) { Spacer(Modifier.height(10.dp)); MyListButton("m:" + item.id, prefs) }
            if (inContinue) { Spacer(Modifier.height(10.dp)); HideFromContinueButton(item, lib, prefs, api) }
            TrailerRef.of(item)?.let { tr -> Spacer(Modifier.height(10.dp)); TvButton("Tráiler", TrailerIcon, primary = false) { openTrailer(tr) } }
            Spacer(Modifier.height(10.dp))
            RateButtons(item.id, api)
            Spacer(Modifier.height(10.dp))
            ReportButton(item.id, item.title, api)
            if (item.cast.isNotEmpty()) Text("Con ${item.cast.take(4).joinToString(", ")}", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            item.director?.let { Text("Dirigida por $it", color = CR.Texto2, style = MaterialTheme.typography.bodySmall) }
            ExtrasSection(item.extras, prefs, nav)
            SagaSection(item, lib, api, nav)
            MoreLikeThis(item.id, api, nav) // IaUi.kt
            Spacer(Modifier.height(24.dp))
        }
        if (wide) Row {
            Poster(item.title, api.posterUrl(item), api, Modifier.width(220.dp).aspectRatio(2f / 3f).background(Color.Black, RoundedCornerShape(12.dp)))
            Spacer(Modifier.width(28.dp))
            Column(Modifier.verticalScroll(rememberScrollState()), content = info)
        } else Column(Modifier.verticalScroll(rememberScrollState())) {
            Poster(item.title, api.posterUrl(item), api, Modifier.fillMaxWidth().height(220.dp))
            Spacer(Modifier.height(16.dp))
            info()
        }
    }
}

@Composable
fun SeriesScreen(show: Show, api: Api, prefs: Prefs, refreshTick: Int, isTv: Boolean, nav: Nav, lib: Library? = null) {
    val openTrailer = rememberTrailerOpener(api)
    LaunchedEffect(api.baseUrl, api.authHeader) { Descubrir.load(api) }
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
            Text(listOfNotNull(show.year?.toString(), ageLabel(show.age), ratingsText(show.rating, show.familyPct), "${episodes.size} episodios").joinToString("  ·  "), color = CR.Texto2)
            BadgeStrip(show.badges, Modifier.padding(top = 4.dp), short = false)
            if (show.genres.isNotEmpty()) Text(show.genres.joinToString(", "), color = CR.Dorado)
            show.plot?.let { Spacer(Modifier.height(8.dp)); Text(it, maxLines = 4) }
            Spacer(Modifier.height(14.dp))
            val label = next.episodeLabel()?.let { "Ver $it" } ?: "Reproducir"
            TvButton(if (prefs.position(next.id) > 0) "Continuar ${next.episodeLabel() ?: ""}" else label, Icons.Filled.PlayArrow,
                modifier = Modifier.focusRequester(focus)) { nav.play(episodes, episodes.indexOf(next), true) }
            EpisodeVersionPicker(episodes, prefs)
            if (!isTv) { Spacer(Modifier.height(10.dp)); MyListButton("s:" + show.id, prefs) }
            val inContinue = remember(show.id, refreshTick) { prefs.continueWatching().any { id -> lib?.byId(id)?.seriesKey == next.seriesKey } }
            if (inContinue) { Spacer(Modifier.height(10.dp)); HideFromContinueButton(next, lib, prefs, api) }
            TrailerRef.of(show)?.let { tr -> Spacer(Modifier.height(10.dp)); TvButton("Tráiler", TrailerIcon, primary = false) { openTrailer(tr) } }
            Spacer(Modifier.height(10.dp))
            RateButtons(show.id, api)
            Spacer(Modifier.height(10.dp))
            ReportButton(show.id, show.name, api)
            IaResumenButton(show, api, prefs)
            if (show.cast.isNotEmpty()) Text("Con ${show.cast.take(4).joinToString(", ")}", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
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
        if (show.extras.isNotEmpty()) item { ExtrasSection(show.extras, prefs, nav) }
        item { MoreLikeThis(show.id, api, nav) } // IaUi.kt
    }
}

/** «Mi lista» en el detalle de una película o serie (celular y tablet; la tele lo tiene en su portada). */
@Composable
private fun MyListButton(key: String, prefs: Prefs) {
    var on by remember(key, prefs.userId) { mutableStateOf(key in prefs.myList) }
    TvButton(if (on) "En Mi lista" else "Mi lista", if (on) Icons.Filled.Check else Icons.Filled.Add, primary = false) {
        val l = prefs.myList
        prefs.myList = if (key in l) l - key else listOf(key) + l
        on = !on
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

/** Sólo para títulos que llegaron después de la última copia completa. Nunca consulta vídeo fuera de casa. */
@Composable
fun MissingCatalogDetail(id: String, series: Boolean, api: Api, prefs: Prefs, refreshTick: Int, isTv: Boolean, nav: Nav, local: Boolean) {
    var result by remember(id, series, api.baseUrl, api.authHeader, local) { mutableStateOf<Library?>(null) }
    var error by remember(id, series, api.baseUrl, api.authHeader, local) { mutableStateOf<String?>(null) }
    var retry by remember(id, series, api.baseUrl, api.authHeader, local) { mutableIntStateOf(0) }
    LaunchedEffect(id, series, api.baseUrl, api.authHeader, local, retry) {
        result = null; error = null
        if (local) { error = "Título no disponible sin conexión."; return@LaunchedEffect }
        try { result = api.catalogDetail(id, series) }
        catch (e: kotlinx.coroutines.CancellationException) { throw e }
        catch (e: Exception) { error = e.message ?: "No se pudo abrir el título." }
    }
    val lib = result
    when {
        error != null -> ErrorBox(error.orEmpty()) { retry++ }
        lib == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        series -> {
            val show = lib.series[id]
            if (show != null && show.episodes.isNotEmpty()) SeriesScreen(show, api, prefs, refreshTick, isTv, nav, lib)
            else ErrorBox("Serie no disponible.") { retry++ }
        }
        else -> {
            val item = lib.byId(id)
            if (item != null) MovieScreen(item, api, prefs, refreshTick, isTv, nav, lib)
            else ErrorBox("Película no disponible.") { retry++ }
        }
    }
}
