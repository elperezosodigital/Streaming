package cr.ticovibes.app

import cr.ticovibes.app.data.startLibrary
import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.unit.dp
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import cr.ticovibes.app.data.AuthException
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.catalogHome
import cr.ticovibes.app.data.LegacyCatalogException
import cr.ticovibes.app.data.NotFoundException
import cr.ticovibes.app.data.ApiHttpException
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Login
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.Route
import cr.ticovibes.app.data.ServerKind
import cr.ticovibes.app.data.UserProfile
import cr.ticovibes.app.ui.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

sealed interface Screen {
    data object Connect : Screen
    data object Loading : Screen
    data class Profiles(val users: List<UserProfile>) : Screen
    data object Setup : Screen
    data object LoginForm : Screen
    data object Home : Screen
    data class Movie(val id: String) : Screen
    data class Series(val key: String) : Screen
    data class Album(val folder: String) : Screen
    data class Artist(val name: String) : Screen
    data class Genre(val name: String) : Screen
    data class Playlist(val id: String) : Screen
    data object Downloads : Screen
    data object Resumen : Screen
    data object Fotos : Screen
    data object Asistente : Screen
}

class MainActivity : ComponentActivity() {

    private lateinit var prefs: Prefs
    private var library by mutableStateOf<Library?>(null)
    private var loading by mutableStateOf(false)
    private var reloadJob: Job? = null
    private var error by mutableStateOf<String?>(null)
    private var refreshTick by mutableIntStateOf(0)
    private val stack = mutableStateListOf<Screen>()
    private var tab by mutableStateOf(Tab.Musica)
    // Las canciones de "Mi biblioteca" viven en MyMusic para que "Reproduciendo" (otra pantalla) también las vea.
    private var mySongs: Set<String>
        get() = MyMusic.songs
        set(v) { MyMusic.songs = v }
    private var musicPlayer by mutableStateOf<androidx.media3.common.Player?>(null)
    // Le falta el correo (o el PIN): sale la ventana para ponerlos, que no se puede cerrar.
    private var completeFor by mutableStateOf<cr.ticovibes.app.data.UserProfile?>(null)
    private var offline by mutableStateOf(false)
    private var askQuality by mutableStateOf<List<MediaItem>?>(null)
    private var update by mutableStateOf<Updater.Update?>(null)
    private var updateProgress by mutableStateOf<Float?>(null)
    private var updateError by mutableStateOf<String?>(null)
    private var updateChecked = false
    // El instalador de Android avisa si no pudo (p. ej. firma distinta): se muestra en el diálogo de la actualización.
    private val installer = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { r ->
        Updater.explain(r.resultCode, r.data)?.let { msg ->
            updateError = msg
            if (update == null) lifecycleScope.launch { Updater.check(prefs.api())?.let { update = it } ?: Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show() }
        }
    }

    private fun launchInstaller(apk: java.io.File) {
        Updater.setPending(this, null)
        try { installer.launch(Updater.installIntent(this, apk)) }
        catch (e: Exception) { updateError = "No se pudo abrir el instalador de Android: ${e.message}" }
    }

    private val isTv by lazy {
        (getSystemService(Context.UI_MODE_SERVICE) as UiModeManager).currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
            packageManager.hasSystemFeature("amazon.hardware.fire_tv")
    }

    private val nav = object : Nav {
        override fun openMovie(item: MediaItem) { stack.add(Screen.Movie(item.id)) }
        override fun openSeries(key: String) { stack.add(Screen.Series(key)) }
        override fun openAlbum(folder: String) { stack.add(Screen.Album(folder)) }
        override fun openArtist(name: String) { stack.add(Screen.Artist(name)) }
        override fun openGenre(name: String) { stack.add(Screen.Genre(name)) }
        override fun openPlaylist(id: String) { stack.add(Screen.Playlist(id)) }
        override fun openDownloads() { if (stack.lastOrNull() != Screen.Downloads) stack.add(Screen.Downloads) }
        override fun openResumen() { if (stack.lastOrNull() != Screen.Resumen) stack.add(Screen.Resumen) }
        override fun openFotos() { if (stack.lastOrNull() != Screen.Fotos) stack.add(Screen.Fotos) }
        override fun openAsistente() { if (stack.lastOrNull() != Screen.Asistente) stack.add(Screen.Asistente) }
        override fun download(items: List<MediaItem>) {
            val (audio, video) = items.partition { it.isAudio }
            audio.forEach { Downloads.enqueue(this@MainActivity, it, "audio") }
            if (video.isNotEmpty()) askQuality = video
            if (audio.isNotEmpty()) Toast.makeText(this@MainActivity, "Descargando ${audio.size} canción(es)", Toast.LENGTH_SHORT).show()
        }
        override fun retry(d: Download) {
            val item = MediaItem.fromJson(d.item)
            Downloads.delete(d.id)
            Downloads.enqueue(this@MainActivity, item, d.quality)
        }
        override fun shuffleAll(items: List<MediaItem>) {
            if (items.isEmpty()) return
            startActivity(PlayerActivity.shuffleIntent(this@MainActivity, items))
        }
        override fun play(queue: List<MediaItem>, index: Int, resume: Boolean) {
            if (queue.isEmpty()) return
            // Lo que se abre queda a mano: volumen parejo, Mis aparatos, Ver juntos y el siguiente episodio.
            library?.memory?.remember(queue.take(1000))
            // Para "Lo más escuchado" en Explorar.
            queue.getOrNull(index)?.takeIf { it.isAudio }?.let { markPlayed(it.id) }
            Widgets.recordSongs(this@MainActivity, queue) // widget «Seguir escuchando» (solo álbumes y playlists)
            startActivity(PlayerActivity.intent(this@MainActivity, queue, index, resume))
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        Device.isTv = isTv
        IconoFireTv.renovar(this) // solo Fire TV, una vez por versión
        Downloads.init(this)
        if (!isTv) Avisos.schedule(this) // avisos al celular: pedidos que llegaron y episodios nuevos
        // La última vez se cayó: mostrar el error para poder mandarlo (una sola vez).
        runCatching {
            val f = java.io.File(filesDir, "ultimo-error.txt")
            if (f.exists()) {
                val txt = f.readText(); f.delete()
                android.app.AlertDialog.Builder(this).setTitle("TicoVibes se cerró la última vez")
                    .setMessage("Tómele una foto y mándesela a Claude:\n\n" + txt.lineSequence().take(18).joinToString("\n"))
                    .setPositiveButton("Listo", null).show()
            }
        }
        Themes.current = Themes.byId(prefs.theme)
        when {
            !prefs.isConfigured -> stack.add(Screen.Connect)
            prefs.isLoggedIn || prefs.password.isNotEmpty() -> { stack.add(Screen.Home); reload() }
            else -> { stack.add(Screen.Loading); chooseProfile() }
        }

        setContent {
            TicoTheme {
                Surface(Modifier.fillMaxSize(), color = CR.AzulNoche) {
                    val api = remember(prefs.server, prefs.password, prefs.token, Route.active, stack.size, stack.lastOrNull()) { prefs.api() }
                    BackHandler(enabled = stack.size > 1) { stack.removeAt(stack.lastIndex) }
                    BackHandler(enabled = stack.size == 1 && stack.last() == Screen.Home && tab != Tab.Musica) { tab = Tab.Musica }

                    LaunchedEffect(stack.size, stack.lastOrNull()) { BottomUi.atBottom = false } // otra página: vuelven
                    // Al cambiar de pantalla, cerrar el teclado: en Fire TV se quedaba abierto sobre «¿Quién está viendo?».
                    val focusManager = androidx.compose.ui.platform.LocalFocusManager.current
                    val rootView = androidx.compose.ui.platform.LocalView.current
                    LaunchedEffect(stack.lastOrNull()) { focusManager.clearFocus(force = true); cr.ticovibes.app.ui.hideIme(rootView) }
                    Box(Modifier.fillMaxSize().nestedScroll(BottomUi.scrollWatch)) {
                        when (val s = stack.last()) {
                            Screen.Connect -> ConnectScreen(prefs, onServer = ::showServer) {
                                stack.clear(); stack.add(Screen.Home); reload()
                            }
                            Screen.Loading -> Box(Modifier.fillMaxSize(), androidx.compose.ui.Alignment.Center) {
                                androidx.compose.material3.CircularProgressIndicator(color = CR.Rojo)
                            }
                            is Screen.Profiles -> ProfilesScreen(s.users, api, isTv, ::loggedIn) { stack.clear(); stack.add(Screen.Connect) }
                            Screen.Setup -> SetupScreen(api, ::loggedIn)
                            Screen.LoginForm -> LoginFormScreen(api, ::loggedIn) { stack.clear(); stack.add(Screen.Connect) }
                            Screen.Home -> HomeScreen(
                                library, loading, error, api, prefs, tab, { tab = it }, refreshTick, isTv, nav,
                                onReload = ::reload,
                                onChangeServer = { stack.add(Screen.Connect) },
                                onDeviceName = { prefs.deviceName = it; RemoteControl.start(this@MainActivity) },
                                onTheme = { t ->
                                    Themes.current = t; prefs.theme = t.id
                                    lifecycleScope.launch { runCatching { prefs.api().saveTheme(t.id) } }
                                },
                                onSwitchUser = ::switchUser,
                                offline = offline,
                                onCheckUpdate = { checkUpdate(silent = false) },
                                mySongs = mySongs,
                                onMyMusic = { a, r -> changeMyMusic(a, r) },
                            )
                            is Screen.Movie -> {
                                val item = library?.byId(s.id)
                                if (item != null) MovieScreen(item, api, prefs, refreshTick, isTv, nav, library)
                                else MissingCatalogDetail(s.id, false, api, prefs, refreshTick, isTv, nav, offline || Route.away)
                            }
                            is Screen.Series -> {
                                val show = library?.show(s.key)
                                if (show != null && (show.episodes.isNotEmpty() || library?.catalogOnly != true)) SeriesScreen(show, api, prefs, refreshTick, isTv, nav, library)
                                else MissingCatalogDetail(s.key, true, api, prefs, refreshTick, isTv, nav, offline || Route.away)
                            }
                            is Screen.Album -> if (s.folder.startsWith("album_") && s.folder.matches(Regex("album_[A-Za-z0-9_-]+"))) {
                                RemoteAlbumScreen(s.folder, api, isTv, nav, mySongs) { a, r -> changeMyMusic(a, r) }
                            } else library?.albums?.get(s.folder)?.let { AlbumScreen(s.folder, it, api, isTv, nav, mySongs) { a, r -> changeMyMusic(a, r) } }
                            is Screen.Artist -> if (s.name.startsWith("artist_") && s.name.matches(Regex("artist_[A-Za-z0-9_-]+"))) {
                                RemoteArtistScreen(s.name, api, nav)
                            } else library?.let { ArtistScreen(s.name, it, api, nav) }
                            is Screen.Genre -> library?.let { GenreScreen(s.name, it, api, nav, offline) }
                            is Screen.Playlist -> library?.let { PlaylistScreen(s.id, it, api, nav) { stack.removeAt(stack.lastIndex) } }
                            Screen.Downloads -> DownloadsTab(api, nav) { d -> playDownload(d) }
                            Screen.Resumen -> ResumenScreen(api, library, nav)
                            Screen.Fotos -> FotosScreen(api) { stack.removeAt(stack.lastIndex) }
                            Screen.Asistente -> AsistenteScreen(api, library, nav) { stack.removeAt(stack.lastIndex) }
                        }
                        update?.let { u ->
                            UpdateDialog(u.versionName, updateProgress, updateError, onInstall = ::installUpdate, onLater = { update = null })
                        }
                        MyMusic.pick?.let { ids -> PlaylistPickerDialog(ids, api) }
                        // Inteligencia artificial (ui/IaUi.kt): canciones parecidas, radio, camino y playlist por descripción.
                        cr.ticovibes.app.ui.Ia.sound?.let { pick -> cr.ticovibes.app.ui.SoundDialog(pick, api, nav) }
                        if (cr.ticovibes.app.ui.Ia.describe) cr.ticovibes.app.ui.DescribePlaylistDialog(api, nav)
                        completeFor?.let { me -> if (stack.last() == Screen.Home) CompleteAccountDialog(me, api) { completeFor = null } }
                        askQuality?.let { items ->
                            QualityDialog(items.size, prefs.downloadQuality, onPick = { q ->
                                prefs.downloadQuality = q
                                items.forEach { Downloads.enqueue(this@MainActivity, it, q) }
                                askQuality = null
                                Toast.makeText(this@MainActivity, "Descargando ${items.size} video(s) en ${qualityLabel(q)}", Toast.LENGTH_SHORT).show()
                            }, onCancel = { askQuality = null })
                        }
                        if (stack.last() !is Screen.Connect && stack.last() !is Screen.Profiles && stack.last() != Screen.Setup && stack.last() != Screen.LoginForm) {
                            // En celular y tablet queda encima de la barra flotante de Radio, Explorar y Biblioteca.
                            val lift = if (!isTv && stack.last() == Screen.Home) 78.dp else 0.dp
                            // Al llegar al fondo de la página se esconde (y la barra también), para no tapar lo último.
                            androidx.compose.animation.AnimatedVisibility(
                                // Fire TV: el mini reproductor no tapa Inicio, Series, Películas ni Mi lista (no se podía quitar);
                                // sale en Música, En vivo, Buscar y las pantallas de álbum, artista y playlist.
                                visible = if (isTv) stack.last().let { s ->
                                    s is Screen.Album || s is Screen.Artist || s is Screen.Playlist || (s == Screen.Home && BottomUi.tvMusicTab)
                                } else !BottomUi.atBottom,
                                enter = androidx.compose.animation.slideInVertically { it * 2 },
                                exit = androidx.compose.animation.slideOutVertically { it * 2 },
                                modifier = Modifier.align(androidx.compose.ui.Alignment.BottomCenter),
                            ) {
                                MiniPlayer(musicPlayer, api, { startActivity(PlayerActivity.attachIntent(this@MainActivity)) },
                                    Modifier.padding(bottom = lift).widthIn(max = 700.dp))
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        musicPlayer = MusicService.instance
        if (prefs.isLoggedIn) lifecycleScope.launch { IaExtras.refresh(prefs.api()) }
        // Tocaron un cuadrito del widget «Seguir escuchando»: ponerlo a sonar.
        if (prefs.isConfigured) Widgets.handle(this, intent) { songs -> nav.play(songs, 0, false) }
        // Volviendo de dar permiso para instalar apps: seguir con la instalación. En Android 11+ activar el permiso
        // cierra TicoVibes, así que el APK pendiente se lee del disco (no de memoria) y se instala al volver a abrirla.
        Updater.pending(this)?.let { apk -> if (Updater.ensurePermissionQuiet(this)) launchInstaller(apk) }
        Downloads.retryFailed(this) // lo que no bajó se vuelve a intentar solo
        if (!isTv && prefs.isLoggedIn) {
            askNotificationsOnce()
            lifecycleScope.launch { Avisos.check(this@MainActivity) }
        }
        refreshTick++ // al volver del reproductor, actualizar "Continuar viendo" y barras de progreso
        if (library != null) syncProgress()
        // ¿Saliste de la casa o volviste? Cambiar de dirección y recargar.
        if (library != null && prefs.isConfigured) lifecycleScope.launch {
            val before = Route.active
            prefs.pickRoute()
            if (Route.active != before) reload()
        }
    }

    /** Android 13+: pedir permiso para los avisos una sola vez (si dice que no, se puede prender en el perfil). */
    private fun askNotificationsOnce() {
        if (android.os.Build.VERSION.SDK_INT < 33) return
        val sp = getSharedPreferences("avisos", MODE_PRIVATE)
        if (sp.getBoolean("asked", false) || Avisos.allowed(this)) return
        sp.edit().putBoolean("asked", true).apply()
        requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 7)
    }

    /** Trae lo que se vio en otros dispositivos (web, Mac, iPhone…). */
    private fun syncProgress() {
        lifecycleScope.launch {
            runCatching { prefs.applyServer(prefs.api().progress()) }.onSuccess { refreshTick++ }
        }
    }

    private fun reload() {
        reloadJob?.cancel()
        loading = true; error = null
        reloadJob = lifecycleScope.launch {
            val thisJob = coroutineContext[Job]
            try {
                // ¿En casa o afuera? Fuera de casa se usa la dirección de internet (solo música).
                prefs.pickRoute()
                val api = prefs.api()
                launch { IaExtras.refresh(api) } // ligada a esta sesión y a este arranque
                val account = prefs.userId
                val nextLibrary = api.startLibrary()
                val sameSession = {
                    prefs.userId == account && prefs.api().authHeader == api.authHeader &&
                        prefs.api().baseUrl == api.baseUrl
                }
                coroutineContext.ensureActive()
                if (!sameSession()) return@launch
                library = nextLibrary
                library?.meVideo?.let { prefs.videoPrefs = cr.ticovibes.app.data.VideoPrefs.fromJson(it) }
                val mine = try { api.myMusic() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
                coroutineContext.ensureActive()
                if (!sameSession()) return@launch
                if (mine != null) { mySongs = mine; MyMusic.loaded = true }
                // Quien entró antes de que se pidiera el correo también ve la ventana para ponerlo.
                if (prefs.isLoggedIn) {
                    val me = try { api.me() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
                    coroutineContext.ensureActive()
                    if (!sameSession()) return@launch
                    if (me != null) {
                        prefs.maxQuality = me.maxQuality ?: ""
                        completeFor = me.takeIf { it.needsEmail || it.needsPin }
                    }
                }
                MyMusic.reload(api, sameSession)
                coroutineContext.ensureActive()
                if (!sameSession()) return@launch
                Jam.resume(this@MainActivity)
                offline = false
                if (!updateChecked) { updateChecked = true; checkUpdate(silent = true) }
                launch(kotlinx.coroutines.Dispatchers.IO) { prefs.flushProgress(api) } // lo visto sin conexión
                RemoteControl.library = library
                Widgets.publishFavorites(this@MainActivity, library)
                Downloads.downloadPendingNext(this@MainActivity)
                RemoteControl.start(this@MainActivity)
                runCatching { prefs.applyServer(api.progress()) }
                refreshTick++
            } catch (e: CancellationException) {
                throw e
            } catch (e: AuthException) {
                RemoteControl.stop(); RemoteControl.library = null; Aparatos.stop()
                if (prefs.isLoggedIn || e.needsLogin) {
                    // Sesión vencida o servidor con usuarios: elegir perfil otra vez.
                    prefs.logout(); stack.clear(); stack.add(Screen.Loading); chooseProfile()
                } else {
                    error = "La contraseña no es correcta."
                    stack.clear(); stack.add(Screen.Connect)
                }
            } catch (e: Exception) {
                error = "No se pudo conectar con el servidor (${prefs.server})."
                // Sin conexión: mostrar lo descargado.
                if (Downloads.list.any { it.isDone }) {
                    library = Downloads.offlineLibrary(prefs.userId)
                    offline = true
                    tab = Tab.Musica
                }
            } finally {
                if (reloadJob === thisJob) loading = false
            }
        }
    }

    private fun checkUpdate(silent: Boolean) {
        lifecycleScope.launch {
            val u = Updater.check(prefs.api())
            if (u != null) { updateError = null; updateProgress = null; update = u }
            else if (!silent) Toast.makeText(this@MainActivity, "TicoVibes está al día (${Updater.currentName})", Toast.LENGTH_SHORT).show()
        }
    }

    private fun installUpdate() {
        val u = update ?: return
        updateError = null; updateProgress = 0f
        lifecycleScope.launch {
            try {
                val apk = Updater.download(this@MainActivity, prefs.api(), u) { updateProgress = it }
                update = null; updateProgress = null
                if (Updater.ensurePermissionQuiet(this@MainActivity)) launchInstaller(apk)
                else {
                    Updater.setPending(this@MainActivity, apk) // se guarda antes de abrir Ajustes: Android puede cerrar la app
                    Toast.makeText(this@MainActivity, "Activa \"Permitir de esta fuente\" para TicoVibes y vuelve: la instalación sigue sola", Toast.LENGTH_LONG).show()
                    Updater.ensurePermission(this@MainActivity)
                }
            } catch (e: Exception) {
                updateProgress = null
                updateError = "No se pudo descargar: ${e.message}"
            }
        }
    }

    /** Pregunta al servidor qué perfiles hay (o si hay que crear el primero). */
    private fun chooseProfile() {
        lifecycleScope.launch {
            try {
                prefs.pickRoute()
                showServer(prefs.api().serverKind())
            }
            catch (e: Exception) {
                error = "No se pudo conectar con el servidor (${prefs.server})."
                stack.clear(); stack.add(Screen.Connect)
            }
        }
    }

    private fun showServer(kind: ServerKind) {
        stack.clear()
        when (kind) {
            is ServerKind.Profiles -> stack.add(Screen.Profiles(kind.users))
            ServerKind.NeedsSetup -> stack.add(Screen.Setup)
            ServerKind.LoginForm -> stack.add(Screen.LoginForm)
            ServerKind.Legacy -> { stack.add(Screen.Home); reload() }
        }
    }

    private fun loggedIn(login: Login) {
        reloadJob?.cancel()
        RemoteControl.stop(); RemoteControl.library = null; Aparatos.stop()
        CloudQueue.offer = null
        MusicaStore.pins = emptyList()
        MusicaStore.folders = emptyList()
        MusicaStore.smart = emptyList()
        MusicaStore.smartOptions = null
        prefs.saveLogin(login)
        completeFor = login.user.takeIf { it.needsEmail || it.needsPin }
        Themes.current = Themes.byId(prefs.theme)
        library = null; tab = Tab.Musica; mySongs = emptySet(); MyMusic.loaded = false; MyMusic.playlists = emptyList(); MyMusic.shared = emptyList(); Jam.leaveLocal(); Widgets.clear(this)
        stack.clear(); stack.add(Screen.Home)
        reload()
        if (!isTv) { askNotificationsOnce(); lifecycleScope.launch { Avisos.check(this@MainActivity) } }
    }

    private fun switchUser() {
        reloadJob?.cancel()
        RemoteControl.stop(); RemoteControl.library = null; Aparatos.stop()
        CloudQueue.offer = null
        MusicaStore.pins = emptyList()
        MusicaStore.folders = emptyList()
        MusicaStore.smart = emptyList()
        MusicaStore.smartOptions = null
        val api = prefs.api()
        lifecycleScope.launch { api.logout() }
        prefs.logout()
        MusicService.instance?.let { it.stop(); it.clearMediaItems() }
        library = null
        stack.clear(); stack.add(Screen.Loading)
        chooseProfile()
    }

    /** Reproduce algo descargado, con sus vecinos descargados en la cola. */
    private fun playDownload(d: Download) {
        val lib = library
        val item = lib?.byId(d.id) ?: MediaItem.fromJson(d.item)
        val q = (if (lib != null) queueFor(lib, item) else listOf(item))
            .filter { x -> Downloads.localFile(x.id) != null }.ifEmpty { listOf(item) }
        nav.play(q, q.indexOf(item).coerceAtLeast(0), true)
    }

    /** Cuenta la canción para "Lo más escuchado" (fuera del objeto nav: el compilador falla con lambdas suspend allí). */
    private fun markPlayed(id: String) {
        lifecycleScope.launch { runCatching { prefs.api().played(id) } }
    }

    /** Agregar o quitar canciones de la biblioteca de este usuario. */
    private fun changeMyMusic(add: List<String>, remove: List<String>) {
        val api = prefs.api()
        val account = prefs.userId
        lifecycleScope.launch {
            val result = runCatching { api.changeMyMusic(add, remove) }
            if (prefs.userId != account || prefs.api().authHeader != api.authHeader ||
                prefs.api().baseUrl != api.baseUrl) return@launch
            result.onSuccess {
                mySongs = it
                if (add.isNotEmpty()) Toast.makeText(this@MainActivity, "Agregado a su biblioteca", Toast.LENGTH_SHORT).show()
            }.onFailure {
                if (it is CancellationException) throw it
                Toast.makeText(this@MainActivity, "No se pudo cambiar su biblioteca", Toast.LENGTH_SHORT).show()
            }
        }
    }

}
