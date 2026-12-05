package cr.ticovibes.app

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
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import cr.ticovibes.app.data.AuthException
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.ui.*
import kotlinx.coroutines.launch

sealed interface Screen {
    data object Connect : Screen
    data object Home : Screen
    data class Movie(val id: String) : Screen
    data class Series(val key: String) : Screen
    data class Album(val folder: String) : Screen
    data class Artist(val name: String) : Screen
}

class MainActivity : ComponentActivity() {

    private lateinit var prefs: Prefs
    private var library by mutableStateOf<Library?>(null)
    private var loading by mutableStateOf(false)
    private var error by mutableStateOf<String?>(null)
    private var refreshTick by mutableIntStateOf(0)
    private val stack = mutableStateListOf<Screen>()
    private var tab by mutableStateOf(Tab.Inicio)

    private val isTv by lazy {
        (getSystemService(Context.UI_MODE_SERVICE) as UiModeManager).currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
            packageManager.hasSystemFeature("amazon.hardware.fire_tv")
    }

    private val nav = object : Nav {
        override fun openMovie(item: MediaItem) { stack.add(Screen.Movie(item.id)) }
        override fun openSeries(key: String) { stack.add(Screen.Series(key)) }
        override fun openAlbum(folder: String) { stack.add(Screen.Album(folder)) }
        override fun openArtist(name: String) { stack.add(Screen.Artist(name)) }
        override fun play(queue: List<MediaItem>, index: Int, resume: Boolean) {
            if (queue.isEmpty()) return
            startActivity(PlayerActivity.intent(this@MainActivity, queue, index, resume))
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        stack.add(if (prefs.isConfigured) Screen.Home else Screen.Connect)
        if (prefs.isConfigured) reload()

        setContent {
            TicoTheme {
                Surface(Modifier.fillMaxSize(), color = CR.AzulNoche) {
                    val api = remember(prefs.server, prefs.password, stack.size) { prefs.api() }
                    BackHandler(enabled = stack.size > 1) { stack.removeAt(stack.lastIndex) }
                    BackHandler(enabled = stack.size == 1 && stack.last() == Screen.Home && tab != Tab.Inicio) { tab = Tab.Inicio }

                    Box(Modifier.fillMaxSize()) {
                        when (val s = stack.last()) {
                            Screen.Connect -> ConnectScreen(prefs) {
                                stack.clear(); stack.add(Screen.Home); reload()
                            }
                            Screen.Home -> HomeScreen(
                                library, loading, error, api, prefs, tab, { tab = it }, refreshTick, isTv, nav,
                                onReload = ::reload,
                                onRescan = ::rescan,
                                onChangeServer = { stack.add(Screen.Connect) },
                                onDeviceName = { prefs.deviceName = it; RemoteControl.start(this@MainActivity) },
                            )
                            is Screen.Movie -> library?.byId(s.id)?.let { MovieScreen(it, api, prefs, refreshTick, isTv, nav) }
                            is Screen.Series -> library?.series?.get(s.key)?.let { SeriesScreen(it, api, prefs, refreshTick, isTv, nav) }
                            is Screen.Album -> library?.albums?.get(s.folder)?.let { AlbumScreen(s.folder, it, api, isTv, nav) }
                            is Screen.Artist -> library?.let { ArtistScreen(s.name, it, api, nav) }
                        }
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        refreshTick++ // al volver del reproductor, actualizar "Continuar viendo" y barras de progreso
        if (library != null) syncProgress()
    }

    /** Trae lo que se vio en otros dispositivos (web, Mac, iPhone…). */
    private fun syncProgress() {
        lifecycleScope.launch {
            runCatching { prefs.applyServer(prefs.api().progress()) }.onSuccess { refreshTick++ }
        }
    }

    private fun reload() {
        loading = true; error = null
        lifecycleScope.launch {
            try {
                val api = prefs.api()
                library = api.library()
                RemoteControl.library = library
                RemoteControl.start(this@MainActivity)
                runCatching { prefs.applyServer(api.progress()) }
                refreshTick++
            } catch (e: AuthException) {
                error = "La contraseña no es correcta."
                stack.clear(); stack.add(Screen.Connect)
            } catch (e: Exception) {
                error = "No se pudo conectar con el servidor (${prefs.server})."
            } finally {
                loading = false
            }
        }
    }

    private fun rescan() {
        Toast.makeText(this, "Escaneando biblioteca…", Toast.LENGTH_SHORT).show()
        lifecycleScope.launch {
            runCatching { prefs.api().rescan() }
                .onFailure { Toast.makeText(this@MainActivity, "No se pudo escanear", Toast.LENGTH_SHORT).show() }
            reload()
        }
    }
}
