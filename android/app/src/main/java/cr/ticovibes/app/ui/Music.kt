package cr.ticovibes.app.ui

import cr.ticovibes.app.data.catalogArtistId
import cr.ticovibes.app.data.catalogSongs
import cr.ticovibes.app.data.songs
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import kotlinx.coroutines.launch
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.automirrored.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem

// Música con la distribución que Hernan ya conoce (biblioteca por Álbumes / Artistas / Canciones,
// álbum con carátula grande, botones Reproducir y Aleatorio, lista numerada), con colores TicoVibes.

fun MediaItem.artistName(): String = artist ?: folder.split(" / ").first()
fun albumTitle(folder: String, tracks: List<MediaItem>): String = tracks.first().album ?: folder.substringAfterLast(" / ")

private enum class MusicView(val label: String) { Recientes("Agregado recientemente"), Playlists("Playlists"), Artistas("Artistas"), Albumes("Álbumes"), Canciones("Canciones"), Atmos("Dolby Atmos"), Descargadas("Descargadas"), Pedidos("Hacer un pedido") }

/** Etiqueta "Dolby Atmos" (rectángulo pequeño, sin forma de pastilla). */
@Composable
fun AtmosBadge(modifier: Modifier = Modifier) {
    Box(modifier.border(1.dp, CR.Texto2, RoundedCornerShape(3.dp)).padding(horizontal = 5.dp, vertical = 1.dp)) {
        Text("Dolby Atmos", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = CR.Texto2, maxLines = 1)
    }
}

/**
 * Música: Artistas, Álbumes y Canciones muestran solo la biblioteca de cada usuario (lo que agregó con
 * "Agregar a mi biblioteca"). El buscador, como en Apple Music, busca en TicoVibes o en Mi biblioteca.
 */
@Composable
fun MusicTab(library: Library, api: Api, nav: Nav, isAdmin: Boolean = false, mySongs: Set<String> = emptySet(),
             onMyMusic: (add: List<String>, remove: List<String>) -> Unit = { _, _ -> }) {
    var view by rememberSaveable { mutableStateOf(if (!library.catalogOnly && library.albums.isEmpty()) MusicView.Pedidos else MusicView.Recientes) }
    var q by rememberSaveable { mutableStateOf("") }
    // En Artistas, Álbumes y Canciones la barra busca solo dentro de esa sección (como en el iPhone),
    // en "Mi biblioteca" o en todo TicoVibes.
    var sectionQ by rememberSaveable { mutableStateOf("") }
    val myLib = remember(library, mySongs) { library.copy(items = library.items.filter { it.isAudio && mySongs.contains(it.id) }) }
    Column(Modifier.fillMaxSize()) {
        val inSection = q.isBlank() && (view == MusicView.Artistas || view == MusicView.Albumes || view == MusicView.Canciones)
        val text = if (inSection) sectionQ else q
        val setText: (String) -> Unit = { if (inSection) sectionQ = it else q = it }
        OutlinedTextField(text, setText,
            placeholder = { Text("Artistas, álbumes, canciones…") },
            singleLine = true, keyboardActions = closeKeyboard(),
            leadingIcon = { Icon(Icons.Filled.Search, null) },
            trailingIcon = { if (text.isNotEmpty()) IconButton({ setText("") }) { Icon(Icons.Filled.Close, "Borrar") } },
            shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp).tvTypeOnClick())
        if (q.isNotBlank()) {
            if (library.catalogOnly) RemoteMusicSearch(library, api, nav, q, false) { }
            else MusicSearchArea(library, myLib, api, nav, q, startMine = false)
            return@Column
        }
        Row(Modifier.padding(start = 4.dp, bottom = 6.dp).horizontalScroll(rememberScrollState())) {
            val hasAtmos = remember(library) { library.catalogOnly || library.music.any { it.atmos } }
            MusicView.entries.filter { (it != MusicView.Atmos || hasAtmos) && it != MusicView.Descargadas }.forEach { v ->
                UnderlineTab(v.label, v == view) { if (v != view) sectionQ = ""; view = v }
            }
        }
        if (library.catalogOnly && view in setOf(MusicView.Recientes, MusicView.Albumes,
                MusicView.Artistas, MusicView.Canciones, MusicView.Atmos)) {
            val remoteView = when (view) {
                MusicView.Artistas -> "artists"
                MusicView.Canciones -> "music"
                else -> "albums"
            }
            RemoteMusicPage(api, nav, remoteView,
                query = if (view in setOf(MusicView.Artistas, MusicView.Albumes, MusicView.Canciones)) sectionQ else "",
                mine = view in setOf(MusicView.Artistas, MusicView.Albumes, MusicView.Canciones),
                atmos = view == MusicView.Atmos,
                sort = if (view == MusicView.Recientes) "recent" else null)
            return@Column
        }
        val needsMine = view == MusicView.Artistas || view == MusicView.Albumes || view == MusicView.Canciones
        val searching = needsMine && sectionQ.isNotBlank()
        // Al buscar dentro de una sección salen los mismos resultados que en Música (MusicSearch.kt).
        if (searching) {
            MusicSearchArea(library, myLib, api, nav, sectionQ, startMine = true)
            return@Column
        }
        val src = myLib
        if (needsMine && !searching && myLib.music.isEmpty()) {
            Column(Modifier.fillMaxWidth().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text("Su biblioteca está vacía", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text("Busque música en TicoVibes o abra Agregado recientemente, y en cada álbum toque \"Agregar a mi biblioteca\".",
                    color = CR.Texto2, textAlign = TextAlign.Center)
                Spacer(Modifier.height(12.dp))
                TvButton("Ver lo agregado recientemente", null, primary = false) { view = MusicView.Recientes }
            }
            return@Column
        }
        // Aleatorio de toda su biblioteca (no se detiene) y "Descargar todo" (en la tele no se descarga), como en el iPhone.
        if (needsMine && !searching) {
            Row(Modifier.padding(horizontal = 6.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                TvButton("Aleatorio", Icons.Filled.Shuffle, primary = false) { nav.shuffleAll(myLib.music) }
                if (!Device.isTv) {
                    Spacer(Modifier.width(10.dp))
                    val pending = myLib.music.filter { t -> cr.ticovibes.app.Downloads.list.none { it.id == t.id && it.state != "error" } }
                    if (pending.isNotEmpty()) TvButton("Descargar todo (${pending.size})", Icons.Filled.Download, primary = false) { nav.download(pending) }
                    else Text("Todo descargado", color = CR.Verde, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        when (view) {
            MusicView.Recientes -> AlbumGrid(library.albums.entries.sortedByDescending { e -> e.value.maxOf { it.mtime } }.take(60), api, nav)
            MusicView.Albumes -> {
                val n = plain(sectionQ.trim())
                val albums = remember(src, n) {
                    src.albums.entries.filter { (folder, t) -> n.isEmpty() || plain(albumTitle(folder, t)).contains(n) || plain(t.first().artistName()).contains(n) }
                }
                if (albums.isEmpty()) NoMatch(sectionQ) else AlbumGrid(albums, api, nav)
            }
            MusicView.Pedidos -> RequestsView(api, isAdmin)
            MusicView.Descargadas -> {}
            MusicView.Playlists -> PlaylistsList(library, api, nav)
            MusicView.Atmos -> AlbumGrid(library.albums.entries.filter { (_, t) -> t.any { it.atmos } }, api, nav)
            MusicView.Artistas -> {
                val artists = remember(src) { src.music.groupBy { it.artistName() }.toSortedMap(String.CASE_INSENSITIVE_ORDER) }
                val n = plain(sectionQ.trim())
                val names = remember(artists, n) { artists.keys.filter { n.isEmpty() || plain(it).contains(n) } }
                if (names.isEmpty()) NoMatch(sectionQ)
                else LazyColumn(contentPadding = PaddingValues(bottom = 110.dp)) {
                    itemsIndexed(names, key = { _, it -> it }) { _, name -> ArtistRow(name, nav) }
                }
            }
            MusicView.Canciones -> {
                val n = plain(sectionQ.trim())
                val songs = remember(src, n) {
                    src.music.filter { n.isEmpty() || plain(it.title).contains(n) || plain(it.artistName()).contains(n) || plain(it.album).contains(n) }
                        .sortedBy { it.title.lowercase() }
                }
                if (songs.isEmpty()) NoMatch(sectionQ)
                else LazyColumn(contentPadding = PaddingValues(bottom = 110.dp)) {
                    itemsIndexed(songs, key = { _, it -> it.id }) { i, t ->
                        SongRow(t, api, leadingArt = true, number = null, nav = nav) { nav.play(songs, i, false) }
                    }
                }
            }
        }
    }
}

@Composable
private fun NoMatch(q: String) {
    Text("Nada coincide con “${q.trim()}”.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
}

/** Para buscar sin importar mayúsculas ni tildes ("cancion" encuentra "Canción"). */
private fun plain(s: String?): String = plainText(s)

@Composable
private fun ArtistRow(name: String, nav: Nav) {
    Row(
        Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { nav.openArtist(name) }
            .padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(48.dp).clip(CircleShape).background(colorFor(name)), Alignment.Center) {
            Text(name.take(1).uppercase(), fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.width(14.dp))
        Text(name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2)
    }
    HorizontalDivider(Modifier.padding(start = 70.dp), color = CR.AzulPanel)
}

@Composable
private fun AlbumGrid(albums: List<Map.Entry<String, List<MediaItem>>>, api: Api, nav: Nav,
                      state: androidx.compose.foundation.lazy.grid.LazyGridState = rememberLazyGridState()) {
    LazyVerticalGrid(GridCells.Adaptive(160.dp), Modifier.fillMaxSize(), state = state, contentPadding = PaddingValues(bottom = 110.dp)) {
        items(albums, key = { it.key }) { (folder, tracks) ->
            MediaCard(albumTitle(folder, tracks), tracks.first().artistName(), api.posterUrl(tracks.first()), api,
                width = 180.dp, icon = Icons.Filled.Album, aspect = 1f) { nav.openAlbum(folder) }
        }
    }
}

@Composable
fun ArtistScreen(name: String, library: Library, api: Api, nav: Nav) {
    if (library.catalogOnly) {
        // Se abre por nombre (menús, fijados): el servidor dice cuál es y se muestran sus álbumes.
        var id by remember(api.baseUrl, api.authHeader, name) { mutableStateOf<String?>(null) }
        var error by remember(api.baseUrl, api.authHeader, name) { mutableStateOf<String?>(null) }
        var retry by remember { mutableIntStateOf(0) }
        LaunchedEffect(api.baseUrl, api.authHeader, name, retry) {
            error = null
            try { id = api.catalogArtistId(name); if (id == null) error = "No se encontró este artista." }
            catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (e: Exception) { error = e.message ?: "No se pudo abrir el artista." }
        }
        Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
            Text(name, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(vertical = 16.dp))
            if (!Device.isTv) { PinButton(api, cr.ticovibes.app.data.MusicPin("artista", name, name), Modifier.fillMaxWidth()); Spacer(Modifier.height(10.dp)) }
            when {
                error != null -> { Text(error.orEmpty(), color = CR.Texto2); TvButton("Reintentar", Icons.Filled.Refresh) { retry++ } }
                id == null -> Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
                else -> RemoteMusicPage(api, nav, "albums", group = id)
            }
        }
        return
    }
    val albums = remember(library, name) { library.albums.entries.filter { (_, t) -> t.any { it.artistName() == name } } }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Text(name, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(vertical = 16.dp))
        if (!Device.isTv) { PinButton(api, cr.ticovibes.app.data.MusicPin("artista", name, name), Modifier.fillMaxWidth()); Spacer(Modifier.height(10.dp)) }
        AlbumGrid(albums, api, nav)
    }
}

@Composable
fun AlbumScreen(folder: String, tracks: List<MediaItem>, api: Api, isTv: Boolean, nav: Nav, mySongs: Set<String> = emptySet(),
                onMyMusic: (add: List<String>, remove: List<String>) -> Unit = { _, _ -> }) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(folder) { if (isTv) runCatching { focus.requestFocus() } }
    val title = albumTitle(folder, tracks)
    val artist = tracks.first().artistName()
    val totalMin = tracks.sumOf { it.durationSec } / 60

    val header: @Composable (Boolean) -> Unit = { centered ->
        Column(horizontalAlignment = if (centered) Alignment.CenterHorizontally else Alignment.Start, modifier = Modifier.fillMaxWidth()) {
            Text(title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold,
                textAlign = if (centered) TextAlign.Center else TextAlign.Start)
            Text(artist, style = MaterialTheme.typography.titleMedium, color = CR.Rojo, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.clickable0 { nav.openArtist(artist) })
            Text(listOfNotNull("${tracks.size} canciones", totalMin.takeIf { it > 0 }?.let { "$it min" }).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            if (tracks.any { it.atmos }) { Spacer(Modifier.height(6.dp)); AtmosBadge() }
            Spacer(Modifier.height(16.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TvButton("Reproducir", Icons.Filled.PlayArrow, primary = false,
                    modifier = Modifier.weight(1f).focusRequester(focus)) { nav.play(tracks, 0, false) }
                TvButton("Aleatorio", Icons.Filled.Shuffle, primary = false, modifier = Modifier.weight(1f)) { nav.play(tracks.shuffled(), 0, false) }
            }
            Spacer(Modifier.height(10.dp))
            val ids = tracks.map { it.id }
            val have = ids.all { mySongs.contains(it) }
            TvButton(if (have) "En mi biblioteca" else "Agregar a mi biblioteca", if (have) Icons.Filled.Check else Icons.Filled.Add, primary = false,
                modifier = Modifier.fillMaxWidth()) { if (have) onMyMusic(emptyList(), ids) else onMyMusic(ids, emptyList()) }
            Spacer(Modifier.height(10.dp))
            TvButton("Agregar a una playlist", Icons.Filled.LibraryAdd, primary = false, modifier = Modifier.fillMaxWidth()) {
                cr.ticovibes.app.MyMusic.pick = ids
            }
            if (!isTv) {
                Spacer(Modifier.height(10.dp))
                PinButton(api, cr.ticovibes.app.data.MusicPin("album", tracks.first().webAlbumKey, title), Modifier.fillMaxWidth())
            }
            if (!isTv) {
                val pending = tracks.filter { t -> cr.ticovibes.app.Downloads.list.none { it.id == t.id && it.state != "error" } }
                Spacer(Modifier.height(10.dp))
                if (pending.isNotEmpty()) TvButton("Descargar álbum", Icons.Filled.Download, primary = false, modifier = Modifier.fillMaxWidth()) { nav.download(pending) }
                else TvButton("Álbum descargado", Icons.Filled.DownloadDone, primary = false, modifier = Modifier.fillMaxWidth()) { nav.openDownloads() }
            }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        if (maxWidth > 700.dp) {
            // Tablet / TV: carátula a la izquierda, canciones a la derecha.
            Row(Modifier.fillMaxSize().padding(24.dp)) {
                Column(Modifier.width(300.dp)) {
                    Poster(folder, api.posterUrl(tracks.first()), api, Modifier.size(300.dp).clip(RoundedCornerShape(8.dp)), Icons.Filled.Album)
                    Spacer(Modifier.height(16.dp))
                    header(false)
                }
                Spacer(Modifier.width(28.dp))
                LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 32.dp)) {
                    itemsIndexed(tracks, key = { _, it -> it.id }) { i, t -> SongRow(t, api, false, i + 1, nav) { nav.play(tracks, i, false) } }
                }
            }
        } else {
            // Celular: carátula grande centrada arriba.
            LazyColumn(Modifier.fillMaxSize().padding(horizontal = 18.dp), contentPadding = PaddingValues(bottom = 32.dp)) {
                item {
                    Box(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 16.dp), Alignment.Center) {
                        Poster(folder, api.posterUrl(tracks.first()), api,
                            Modifier.fillMaxWidth(0.72f).aspectRatio(1f).clip(RoundedCornerShape(8.dp)), Icons.Filled.Album)
                    }
                    header(true)
                    Spacer(Modifier.height(12.dp))
                }
                itemsIndexed(tracks, key = { _, it -> it.id }) { i, t -> SongRow(t, api, false, i + 1, nav) { nav.play(tracks, i, false) } }
            }
        }
    }
}

@Composable
fun SongRow(t: MediaItem, api: Api, leadingArt: Boolean, number: Int?, nav: Nav? = null,
            extraMenu: List<SongAction> = emptyList(), onClick: () -> Unit) {
    Column {
        Row(
            Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = onClick)
                .padding(horizontal = 6.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (leadingArt) {
                Poster(t.album ?: t.folder, api.posterUrl(t), api, Modifier.size(44.dp).clip(RoundedCornerShape(4.dp)), Icons.Filled.MusicNote)
                Spacer(Modifier.width(12.dp))
            } else if (number != null) {
                Text("$number", color = CR.Texto2, modifier = Modifier.width(32.dp))
            }
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(t.title, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (t.atmos) { Spacer(Modifier.width(8.dp)); AtmosBadge() }
                }
                if (leadingArt) Text(t.artistName(), style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
            }
            if (t.durationSec > 0) Text(formatTime(t.durationSec * 1000), color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            if (nav != null) DownloadIcon(t, nav)
            QueueMenuButton(t, extraMenu, nav)
        }
        HorizontalDivider(Modifier.padding(start = if (leadingArt) 62.dp else 38.dp), color = CR.AzulPanel)
    }
}

/** Opción extra del menú ⋮ de una canción (p. ej. "Quitar de esta playlist"). */
data class SongAction(val label: String, val icon: androidx.compose.ui.graphics.vector.ImageVector, val run: () -> Unit)

/** Botón ⋮ de cada canción, con las opciones de Apple Music (ver songActions en MusicSearch.kt),
 *  más las propias de la pantalla (p. ej. "Quitar de esta playlist"). */
@Composable
fun QueueMenuButton(t: MediaItem, extra: List<SongAction> = emptyList(), nav: Nav? = null) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    MoreMenuButton(songActions(ctx, t, nav, scope) + (if (extra.isEmpty()) emptyList() else listOf(null) + extra))
}

/** Texto tocable sin decoración (el artista en rojo, como enlace). */
fun Modifier.clickable0(onClick: () -> Unit): Modifier = this.then(Modifier.tvFocusable(RoundedCornerShape(4.dp), grow = 1.02f, onClick = onClick))

/** Barra de abajo con lo que está sonando; tocarla abre "Reproduciendo". */
@Composable
fun MiniPlayer(player: androidx.media3.common.Player?, api: Api, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    // Suena música en otro aparato mío (y aquí no): «Sonando en <aparato>» (Mis aparatos, como Spotify Connect).
    val elsewhere = cr.ticovibes.app.Aparatos.playingElsewhere(androidx.compose.ui.platform.LocalContext.current)
    if (player == null) { elsewhere?.let { SonandoEnBar(it, modifier) }; return }
    var tick by remember { mutableIntStateOf(0) }
    LaunchedEffect(player) { while (true) { tick++; kotlinx.coroutines.delay(1000) } }
    val id = remember(tick) { player.currentMediaItem?.mediaId }
    val title = remember(tick) { player.mediaMetadata.title?.toString() ?: "" }
    val artist = remember(tick) { player.mediaMetadata.artist?.toString() ?: "" }
    val playing = remember(tick) { player.isPlaying }
    val atmos = remember(tick) { player.mediaMetadata.extras?.getBoolean("atmos") == true }
    val radio = remember(tick) { player.isRadio() }
    val station = remember(tick) { player.currentMediaItem?.mediaMetadata }
    if (id == null) { elsewhere?.let { SonandoEnBar(it, modifier) }; return }
    Column(modifier) {
    if (!playing && elsewhere != null) SonandoEnBar(elsewhere)
    Row(
        Modifier.fillMaxWidth().padding(8.dp)
            .tvFocusable(RoundedCornerShape(8.dp), grow = 1.01f, onClick = onOpen)
            .background(CR.AzulPanel)
            .padding(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (radio) StationLogo(station?.title?.toString() ?: "", station?.extras?.getString("logo"), api, Modifier.size(44.dp).clip(RoundedCornerShape(4.dp)))
        else Poster(title, "${api.baseUrl}/art/$id", api, Modifier.size(44.dp).clip(RoundedCornerShape(4.dp)), Icons.Filled.MusicNote)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(if (radio) station?.title?.toString() ?: title else title, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (radio) "● En vivo · " + (liveLine(player.mediaMetadata, station) ?: "") else artist, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
                if (atmos) { Spacer(Modifier.width(6.dp)); AtmosBadge() }
            }
        }
        Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { if (playing) player.pause() else player.play(); tick++ }.padding(8.dp)) {
            Icon(if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow, if (playing) "Pausa" else "Reproducir", Modifier.size(30.dp))
        }
        Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { player.seekToNext(); tick++ }.padding(8.dp)) {
            Icon(Icons.Filled.SkipNext, "Siguiente", Modifier.size(30.dp))
        }
    }
    }
}

/** Pedidos: cada quien pide una canción, álbum, artista, película o serie; el administrador los marca. */
@Composable
fun RequestsView(api: Api, isAdmin: Boolean) {
    val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf<List<Api.MusicRequest>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var kind by remember { mutableStateOf("album") }
    var artist by remember { mutableStateOf("") }
    var title by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    // Identificar: buscar en internet y tocar el correcto.
    var idType by remember { mutableStateOf("cancion") }
    var idQuery by remember { mutableStateOf("") }
    var idResults by remember { mutableStateOf<List<Api.IdentifyResult>?>(null) }
    var idBusy by remember { mutableStateOf(false) }
    var idError by remember { mutableStateOf<String?>(null) }
    var asked by remember { mutableStateOf(setOf<String>()) }
    var idRelated by remember { mutableStateOf<List<Api.IdentifyResult>>(emptyList()) }
    var heard by remember { mutableStateOf<String?>(null) } // lo que se entendió del audio
    var listening by remember { mutableStateOf<String?>(null) } // "cancion" | "dialogo" mientras graba
    var caps by remember { mutableStateOf(Api.IdentifyCaps(false, false)) }
    // Editar un pedido: corregir el nombre para que coincida con la biblioteca.
    var editingId by remember { mutableStateOf<String?>(null) }
    var editArtist by remember { mutableStateOf("") }
    var editTitle by remember { mutableStateOf("") }
    var editYear by remember { mutableStateOf("") }
    var editError by remember { mutableStateOf<String?>(null) }
    // Responder un pedido (administrador): nota opcional y el estado, como en el iPhone.
    var answeringId by remember { mutableStateOf<String?>(null) }
    var answerNote by remember { mutableStateOf("") }
    // Filtro del administrador: ver solo los pedidos de una persona ("" = todos).
    var person by rememberSaveable { mutableStateOf("") }
    val context = androidx.compose.ui.platform.LocalContext.current
    val hasMic = remember { cr.ticovibes.app.AudioCapture.hasMic(context) }
    LaunchedEffect(Unit) { if (hasMic) caps = api.identifyCaps() }
    fun load() { scope.launch { runCatching { api.requests() }.onSuccess { list = it; error = null }.onFailure { error = "No se pudieron cargar los pedidos" } } }
    fun search() {
        val q = idQuery.trim()
        if (q.length < 2) { idError = "Escribe al menos dos letras"; return }
        idBusy = true; idError = null
        val t = idType
        scope.launch {
            runCatching { api.identifyFull(t, q) }
                .onSuccess { if (t == idType) { idResults = it.results; idRelated = it.related } }
                .onFailure { idResults = null; idRelated = emptyList(); idError = it.message ?: "No se pudo buscar" }
            idBusy = false
        }
    }
    // Escuchar: canción con Shazam, o diálogo de película o serie (lo pasa a texto el server).
    fun listen() {
        val mode = if (idType == "cancion") "cancion" else "dialogo"
        listening = mode; idError = null; heard = null
        scope.launch {
            if (mode == "cancion") {
                runCatching { cr.ticovibes.app.AudioCapture.listenSong(context) { api.shazamToken() } }
                    .onSuccess { m ->
                        listening = null
                        if (m == null) idError = "Shazam no reconoció la canción. Acércate a la música y prueba otra vez."
                        else { heard = "Shazam: «${m.title}» de ${m.artist}"; idQuery = "${m.artist} - ${m.title}"; search() }
                    }
                    .onFailure { listening = null; idError = it.message ?: "No se pudo escuchar" }
            } else {
                runCatching {
                    val file = cr.ticovibes.app.AudioCapture.recordDialogue(context)
                    listening = "pensando"
                    api.identifyAudio(file, idType)
                }.onSuccess { d ->
                    listening = null
                    heard = if (d.text.isNotBlank()) "Se entendió: «${d.text}»" else null
                    idResults = d.results; idRelated = emptyList()
                    d.note?.let { idError = it }
                }.onFailure { listening = null; idError = it.message ?: "No se pudo identificar" }
            }
        }
    }
    val micPermission = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) listen() else idError = "Sin permiso para el micrófono no se puede escuchar."
    }
    fun askListen() {
        val granted = androidx.core.content.ContextCompat.checkSelfPermission(context, android.Manifest.permission.RECORD_AUDIO) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED
        if (granted) listen() else micPermission.launch(android.Manifest.permission.RECORD_AUDIO)
    }
    fun ask(r: Api.IdentifyResult, k: String) {
        val key = "$k|${r.extId ?: r.title}|${r.artist}"
        scope.launch {
            runCatching {
                if (k == "album") api.createRequest("album", r.artist.orEmpty(), r.album.orEmpty(), "", r.year, r.image)
                else api.createRequest(k, r.artist.orEmpty(), r.title, "", r.year, r.image, r.extId)
            }.onSuccess { asked = asked + key; load() }.onFailure { idError = it.message ?: "No se pudo pedir" }
        }
    }
    LaunchedEffect(Unit) { load() }

    LazyColumn(contentPadding = PaddingValues(bottom = 32.dp)) {
        item {
            SectionTitle("Identificar y pedir")
            Text("¿No sabes el nombre exacto? Escribe lo que te acuerdes, búscalo en internet y toca el correcto.", color = CR.Texto2, modifier = Modifier.padding(6.dp))
            Row { listOf("cancion" to "Canción", "pelicula" to "Película", "serie" to "Serie").forEach { (k, l) ->
                UnderlineTab(l, k == idType) { idType = k; idResults = null; if (idQuery.trim().length >= 2) search() } } }
            Row(Modifier.widthIn(max = 620.dp).padding(6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(idQuery, { idQuery = it.take(150) },
                    label = { Text(when (idType) { "pelicula" -> "Ej.: Coco"; "serie" -> "Ej.: La Casa de Papel"; else -> "Ej.: Debi Nova - Gran Ola" }) },
                    singleLine = true, keyboardActions = closeKeyboard { if (!idBusy) search() }, modifier = Modifier.weight(1f).tvTypeOnClick())
                TvButton(if (idBusy) "Buscando…" else "Buscar", Icons.Filled.Search) { if (!idBusy) search() }
            }
            val canSong = hasMic && caps.shazamAndroid && cr.ticovibes.app.AudioCapture.shazamAvailable
            val canDialogue = hasMic && caps.dialogue
            if ((idType == "cancion" && canSong) || (idType != "cancion" && canDialogue)) {
                Row(Modifier.padding(6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TvButton(when (listening) {
                        "cancion" -> "Escuchando…"; "dialogo" -> "Grabando 12 s…"; "pensando" -> "Pasando a texto…"
                        else -> if (idType == "cancion") "Escuchar canción" else "Grabar diálogo"
                    }, Icons.Filled.Mic, primary = false) { if (listening == null) askListen() }
                    Text(if (idType == "cancion") "Pon el teléfono cerca de la música." else "Acerca el teléfono a la tele mientras hablan. Solo acierta con frases conocidas.",
                        style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                }
            }
            heard?.let { Text(it, color = CR.Texto2, modifier = Modifier.padding(6.dp)) }
            idError?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(6.dp)) }
            if (idResults?.isEmpty() == true) Text("No encontré nada con eso. Prueba con otras palabras o pídelo a mano.", color = CR.Texto2, modifier = Modifier.padding(6.dp))
        }
        val found = idResults.orEmpty()
        items(found.size) { i -> IdentifyRow(found[i], asked) { r, k -> ask(r, k) } }
        if (idRelated.isNotEmpty()) item {
            Text("🎬 Esta canción sale en una banda sonora. ¿Buscabas la película o la serie?", fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(6.dp))
        }
        items(idRelated.size) { i -> IdentifyRow(idRelated[i], asked) { r, k -> ask(r, k) } }
        item {
            SectionTitle("Pedir a mano")
            Row { listOf("album" to "Álbum", "cancion" to "Canción", "artista" to "Artista", "pelicula" to "Película", "serie" to "Serie").forEach { (k, l) -> UnderlineTab(l, k == kind) { kind = k } } }
            val video = kind == "pelicula" || kind == "serie"
            Column(Modifier.widthIn(max = 520.dp).padding(6.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (!video) OutlinedTextField(artist, { artist = it.take(100) }, label = { Text("Artista") }, singleLine = true, keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                if (kind != "artista") OutlinedTextField(title, { title = it.take(150) },
                    label = { Text(when (kind) { "album" -> "Álbum"; "cancion" -> "Canción"; "pelicula" -> "Película"; else -> "Serie" }) },
                    singleLine = true, keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                OutlinedTextField(note, { note = it.take(300) }, label = { Text("Nota (opcional)") }, singleLine = true, keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                TvButton("Pedir", Icons.Filled.Send) {
                    if (!video && artist.isBlank()) { error = "Escribe el artista"; return@TvButton }
                    if (video && title.isBlank()) { error = "Escribe el nombre"; return@TvButton }
                    scope.launch {
                        runCatching { api.createRequest(kind, if (video) "" else artist.trim(), title.trim(), note.trim()) }
                            .onSuccess { artist = ""; title = ""; note = ""; error = null; person = ""; load() }
                            .onFailure { error = it.message ?: "No se pudo enviar el pedido" }
                    }
                }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        SectionTitle(if (isAdmin) "Todos los pedidos" else "Mis pedidos")
        }
        val all = list.orEmpty()
        val people = if (isAdmin) requestPeople(all) else emptyList()
        // Si a esa persona ya no le quedan pedidos, se vuelven a ver todos.
        val chosen = people.firstOrNull { it.first == person }
        val items = if (chosen == null) all else all.filter { it.userId == chosen.first }
        if (people.size > 1) item {
            val everyone = "Todos (${all.size})"
            Row(Modifier.widthIn(max = 520.dp).padding(6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Pedidos de", color = CR.Texto2)
                Picker(chosen?.second ?: everyone, listOf("" to everyone) + people, Modifier.weight(1f)) { person = it }
            }
        }
        if (list != null && items.isEmpty()) item { Text("Todavía no hay pedidos.", color = CR.Texto2, modifier = Modifier.padding(6.dp)) }
        items(items.size) { i ->
            val r = items[i]
            Column {
            Row(Modifier.fillMaxWidth().padding(vertical = 3.dp).background(CR.AzulPanel, RoundedCornerShape(8.dp)).padding(12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(if (r.kind == "pelicula" || r.kind == "serie") r.title + (r.year?.let { " ($it)" } ?: "")
                         else listOf(r.artist, r.title).filter { it.isNotBlank() }.joinToString(" · "), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(listOfNotNull(when (r.kind) { "album" -> "Álbum"; "cancion" -> "Canción"; "pelicula" -> "Película"; "serie" -> "Serie"; else -> "Artista" },
                        if (isAdmin) r.userName else null, r.note).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
                    Text(when (r.status) { "agregado" -> "Agregado"; "rechazado" -> "No se pudo agregar"; else -> "Pendiente" } + (r.adminNote?.let { ": $it" } ?: ""),
                        style = MaterialTheme.typography.bodySmall,
                        color = when (r.status) { "agregado" -> CR.Verde; "rechazado" -> MaterialTheme.colorScheme.error; else -> CR.Rojo })
                }
                if (isAdmin && r.status == "pendiente") {
                    Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { scope.launch { runCatching { api.updateRequest(r.id, "agregado") }; load() } }.padding(8.dp)) {
                        Icon(Icons.Filled.Check, "Marcar agregado", tint = CR.Verde)
                    }
                    Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { scope.launch { runCatching { api.updateRequest(r.id, "rechazado") }; load() } }.padding(8.dp)) {
                        Icon(Icons.Filled.Close, "Rechazar", tint = CR.Texto2)
                    }
                }
                if (isAdmin) {
                    Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) {
                        if (answeringId == r.id) answeringId = null
                        else { answeringId = r.id; answerNote = r.adminNote.orEmpty(); editingId = null }
                    }.padding(8.dp)) {
                        Icon(Icons.AutoMirrored.Filled.Reply, "Responder", tint = CR.Texto2)
                    }
                }
                if (isAdmin || r.status == "pendiente") {
                    Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) {
                        if (editingId == r.id) editingId = null
                        else { editingId = r.id; editArtist = r.artist; editTitle = r.title; editYear = r.year.orEmpty(); editError = null }
                    }.padding(8.dp)) {
                        Icon(Icons.Filled.Edit, "Editar", tint = CR.Texto2)
                    }
                    Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { scope.launch { runCatching { api.deleteRequest(r.id) }; load() } }.padding(8.dp)) {
                        Icon(Icons.Filled.Delete, "Borrar", tint = CR.Texto2)
                    }
                }
            }
            if (answeringId == r.id) {
                val answer: (String) -> Unit = { status ->
                    scope.launch { runCatching { api.updateRequest(r.id, status, answerNote.trim()) }; answeringId = null; load() }
                }
                Column(Modifier.widthIn(max = 520.dp).padding(6.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(answerNote, { answerNote = it.take(300) }, label = { Text("Respuesta (opcional)") }, modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        TvButton("Ya está agregado", Icons.Filled.CheckCircle) { answer("agregado") }
                        TvButton("No se pudo agregar", Icons.Filled.Cancel, primary = false) { answer("rechazado") }
                        if (r.status != "pendiente") TvButton("Volver a pendiente", Icons.Filled.Schedule, primary = false) { answer("pendiente") }
                        TvButton("Cerrar", null, primary = false) { answeringId = null }
                    }
                }
            }
            if (editingId == r.id) {
                val video = r.kind == "pelicula" || r.kind == "serie"
                Column(Modifier.widthIn(max = 520.dp).padding(6.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Escríbelo igual que en la biblioteca: si coincide, pasa solo a Agregado.", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                    if (!video) OutlinedTextField(editArtist, { editArtist = it.take(120) }, label = { Text("Artista") }, singleLine = true, keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                    if (r.kind != "artista") OutlinedTextField(editTitle, { editTitle = it.take(160) }, label = { Text("Nombre") }, singleLine = true, keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                    if (video) OutlinedTextField(editYear, { editYear = it.filter(Char::isDigit).take(4) }, label = { Text("Año") }, singleLine = true, keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        TvButton("Guardar", Icons.Filled.Check) {
                            scope.launch {
                                runCatching { api.editRequest(r.id, if (video) null else editArtist.trim(), if (r.kind == "artista") null else editTitle.trim(), if (video) editYear else null) }
                                    .onSuccess { editingId = null; load() }
                                    .onFailure { editError = it.message ?: "No se pudo guardar" }
                            }
                        }
                        TvButton("Cancelar", null, primary = false) { editingId = null }
                    }
                    editError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
            }
            }
        }
    }
}

/** Quiénes han pedido algo, por orden alfabético: id y «Nombre (cuántos)». La lista viene con lo más nuevo primero. */
private fun requestPeople(list: List<Api.MusicRequest>): List<Pair<String, String>> =
    list.groupBy { it.userId }.map { (id, rows) -> Triple(id, rows.first().userName, rows.size) }
        .sortedBy { it.second.lowercase() }.map { (id, name, n) -> id to "$name ($n)" }

/** Una opción de Identificar, con su póster o carátula y los botones para pedir. */
@Composable
private fun IdentifyRow(r: Api.IdentifyResult, asked: Set<String>, ask: (Api.IdentifyResult, String) -> Unit) {
    val video = r.type != "cancion"
    Row(Modifier.fillMaxWidth().padding(vertical = 3.dp).background(CR.AzulPanel, RoundedCornerShape(8.dp)).padding(10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(width = 52.dp, height = if (video) 78.dp else 52.dp).clip(RoundedCornerShape(4.dp)).background(CR.AzulNoche)) {
            r.image?.let { coil.compose.AsyncImage(it, null, Modifier.fillMaxSize(), contentScale = androidx.compose.ui.layout.ContentScale.Crop) }
        }
        Column(Modifier.weight(1f)) {
            Text(r.title, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text((if (video) listOf(r.year, r.original) else listOf(r.artist, r.album, r.year)).filterNotNull().filter { it.isNotBlank() }.joinToString(" · "),
                style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            r.overview?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 2, overflow = TextOverflow.Ellipsis) }
            if (r.have) Text("Ya está en TicoVibes", style = MaterialTheme.typography.bodySmall, color = CR.Verde, fontWeight = FontWeight.Bold)
        }
        val key = "${r.type}|${r.extId ?: r.title}|${r.artist}"
        TvButton(if (key in asked) "Pedido ✓" else "Pedir", null, primary = key !in asked) { if (key !in asked) ask(r, r.type) }
        if (!video && !r.album.isNullOrBlank() && r.album != r.title) {
            val akey = "album|${r.extId ?: r.title}|${r.artist}"
            TvButton(if (akey in asked) "Álbum ✓" else "Pedir álbum", null, primary = false) { if (akey !in asked) ask(r, "album") }
        }
    }
}


// ---------- Música en el celular y la tablet ----------

/** Secciones de Música en el celular y la tablet, en el orden de la lista. */
val PHONE_MUSIC = listOf(
    Triple("playlists", "Playlists", Icons.AutoMirrored.Filled.QueueMusic),
    Triple("artistas", "Artistas", Icons.Filled.Person),
    Triple("albumes", "Álbumes", Icons.Filled.Album),
    Triple("canciones", "Canciones", Icons.Filled.MusicNote),
    Triple("atmos", "Dolby Atmos", Icons.Filled.Hd),
    Triple("descargadas", "Descargadas", Icons.Filled.Download),
    Triple("podcasts", "Podcasts", Icons.Filled.Mic),
    Triple("audiolibros", "Audiolibros", Icons.AutoMirrored.Filled.MenuBook),
    Triple("filas", "Filas anteriores", Icons.Filled.History),
    Triple("fiesta", "Fiesta y karaoke", Icons.Filled.Celebration),
    Triple("semana", "Mi semana", Icons.Filled.CalendarViewWeek),
    Triple("mes", "Mi mes", Icons.Filled.CalendarMonth),
    Triple("hoy", "Un día como hoy", Icons.Filled.Cake),
    Triple("adivina", "Adivina la canción", Icons.Filled.Quiz),
    Triple("aparatos", "Mis aparatos", Icons.Filled.Speaker),
    Triple("pedidos", "Hacer un pedido", Icons.AutoMirrored.Filled.PlaylistAdd),
)

/**
 * Música del celular y la tablet (pedido de Hernan, 2026-12-12): arriba la lista de secciones y debajo todo lo
 * que era Explorar. Cada sección trae sus botones Aleatorio y Descargar todo. Igual que el iPhone.
 * [section] es la sección abierta (null = la lista); el título y el botón Atrás los pone HomeScreen.
 */
@Composable
fun PhoneMusic(library: Library, videoLib: Library, api: Api, prefs: cr.ticovibes.app.data.Prefs, nav: Nav, isAdmin: Boolean,
               mySongs: Set<String>, onMyMusic: (add: List<String>, remove: List<String>) -> Unit,
               section: String?, offline: Boolean = false, onSection: (String?) -> Unit) {
    val myLib = remember(library, mySongs) { library.copy(items = library.items.filter { it.isAudio && mySongs.contains(it.id) }) }
    var legacyCatalog by remember(api.baseUrl, api.authHeader) { mutableStateOf(false) }
    val useRemote = !legacyCatalog && !offline
    if (section == null) {
        var q by rememberSaveable { mutableStateOf("") }
        Column(Modifier.fillMaxSize()) {
            OutlinedTextField(q, { q = it }, placeholder = { Text("Artistas, álbumes, canciones…") }, singleLine = true,
                keyboardActions = closeKeyboard(), leadingIcon = { Icon(Icons.Filled.Search, null) },
                trailingIcon = { if (q.isNotEmpty()) IconButton({ q = "" }) { Icon(Icons.Filled.Close, "Borrar") } },
                shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp).tvTypeOnClick())
            if (q.isNotBlank()) {
                if (useRemote) RemoteMusicSearch(library, api, nav, q, false) { legacyCatalog = true }
                else MusicSearchArea(library, myLib, api, nav, q, startMine = false)
                return@Column
            }
            val hasAtmos = remember(library) { library.catalogOnly || library.music.any { it.atmos } }
            ExploreTab(library, videoLib, api, prefs, nav, mySongs, musicOnly = true, header = {
                item {
                    Column {
                        // «Seguir donde ibas en …» y lo fijado arriba (playlists, álbumes, artistas).
                        if (library.catalogOnly || library.music.isNotEmpty()) MusicaHomeTop(library, api, nav, onSection)
                        PHONE_MUSIC.filter { it.first != "atmos" || hasAtmos }.forEach { (k, label, icon) ->
                            Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { onSection(k) }
                                .padding(horizontal = 8.dp, vertical = 13.dp), verticalAlignment = Alignment.CenterVertically) {
                                Icon(icon, null, tint = CR.Rojo, modifier = Modifier.size(24.dp))
                                Spacer(Modifier.width(16.dp))
                                Text(label, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                                Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2)
                            }
                            HorizontalDivider(color = CR.AzulPanel)
                        }
                        Spacer(Modifier.height(8.dp))
                    }
                }
            })
        }
        return
    }

    // Secciones nuevas: filas anteriores, fiesta, semana, mes, un día como hoy, inteligentes y carpetas (MusicaUi.kt).
    if (MusicaSection(section, library, api, nav, onSection)) return

    // Una sección abierta: buscador (Artistas, Álbumes, Canciones), Aleatorio + Descargar todo, y la lista.
    var sectionQ by rememberSaveable(section) { mutableStateOf("") }
    val searchable = section == "playlists" || section == "artistas" || section == "albumes" || section == "canciones"
    val searching = searchable && sectionQ.isNotBlank()
    if (useRemote && section in setOf("artistas", "albumes", "canciones", "atmos")) {
        Column(Modifier.fillMaxSize()) {
            OutlinedTextField(sectionQ, { sectionQ = it }, placeholder = { Text("Buscar") },
                singleLine = true, modifier = Modifier.fillMaxWidth().padding(6.dp).tvTypeOnClick())
            val view = when (section) { "artistas" -> "artists"; "canciones" -> "music"; else -> "albums" }
            if (sectionQ.isBlank()) {
                val actionSongs = if (section == "atmos") library.music.filter { it.atmos } else myLib.music
                if (library.catalogOnly) RemoteSectionButtons(api, library, nav, mySongs, atmos = section == "atmos")
                else if (actionSongs.isNotEmpty()) SectionButtons(actionSongs, nav, canDownload = true)
                if (section == "albumes") AlbumShuffleButton(api, nav, mine = true, modifier = Modifier.fillMaxWidth().padding(6.dp), catalogOnly = true)
            }
            RemoteMusicPage(api, nav, view, sectionQ, mine = section != "atmos", atmos = section == "atmos") { legacyCatalog = true }
        }
        return
    }
    val src = myLib
    val downloaded = remember(cr.ticovibes.app.Downloads.list.size, prefs.userId) {
        cr.ticovibes.app.Downloads.offlineLibrary(prefs.userId).music.map { d -> library.byId(d.id) ?: d }
    }
    val songs: List<MediaItem> = when (section) {
        "playlists" -> cr.ticovibes.app.MyMusic.playlists.flatMap { it.songs }.distinct().mapNotNull { library.byId(it) }
        "artistas", "albumes", "canciones" -> myLib.music
        "atmos" -> library.music.filter { it.atmos }
        "descargadas" -> downloaded
        else -> emptyList()
    }
    Column(Modifier.fillMaxSize()) {
        if (searchable) {
            OutlinedTextField(sectionQ, { sectionQ = it },
                placeholder = { Text("Artistas, álbumes, canciones…") },
                singleLine = true, keyboardActions = closeKeyboard(), leadingIcon = { Icon(Icons.Filled.Search, null) },
                trailingIcon = { if (sectionQ.isNotEmpty()) IconButton({ sectionQ = "" }) { Icon(Icons.Filled.Close, "Borrar") } },
                shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp).tvTypeOnClick())
        }
        // Al buscar dentro de una sección salen los mismos resultados que en Música (MusicSearch.kt).
        if (searching) {
            MusicSearchArea(library, myLib, api, nav, sectionQ, startMine = true)
            return@Column
        }
        if (library.catalogOnly && section == "playlists")
            RemoteSectionButtons(api, library, nav, remember(cr.ticovibes.app.MyMusic.playlists) { cr.ticovibes.app.MyMusic.playlists.flatMap { it.songs }.toSet() }, atmos = false)
        else if (!searching && songs.isNotEmpty()) SectionButtons(songs, nav, canDownload = section != "descargadas")
        when (section) {
            "pedidos" -> RequestsView(api, isAdmin)
            "podcasts" -> PodcastsSection(api)
            "audiolibros" -> AudiobooksSection(api, isAdmin)
            "adivina" -> AdivinaScreen(api)
            "aparatos" -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp)) { AparatosPanel() }
            "playlists" -> PlaylistsList(library, api, nav, onSection)
            "atmos" -> AlbumGrid(library.albums.entries.filter { (_, t) -> t.any { it.atmos } }, api, nav)
            "descargadas" -> if (songs.isEmpty()) EmptyMusic("Nada descargado todavía", "Toque Descargar en un álbum, una playlist o una canción para escucharla sin internet.")
                else LazyColumn(contentPadding = PaddingValues(bottom = 110.dp)) {
                    itemsIndexed(songs, key = { _, it -> it.id }) { i, t -> SongRow(t, api, leadingArt = true, number = null, nav = nav) { nav.play(songs, i, false) } }
                }
            else -> {
                if (!searching && myLib.music.isEmpty()) {
                    EmptyMusic("Su biblioteca está vacía", "Busque música en TicoVibes y, en cada álbum, toque \"Agregar a mi biblioteca\".")
                    return@Column
                }
                val n = plain(sectionQ.trim())
                when (section) {
                    "albumes" -> {
                        val albums = remember(src, n) {
                            src.albums.entries.filter { (folder, t) -> n.isEmpty() || plain(albumTitle(folder, t)).contains(n) || plain(t.first().artistName()).contains(n) }
                                .sortedBy { (folder, t) -> albumTitle(folder, t).lowercase() }
                        }
                        if (albums.isEmpty()) NoMatch(sectionQ) else Column {
                            // Cada álbum completo y en su orden, con los álbumes en desorden.
                            AlbumShuffleButton(api, nav, mine = true, modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp))
                            // Índice A–Z al costado, como en Apple Music y el iPhone.
                            val grid = rememberLazyGridState()
                            val targets = remember(albums) { IndexLetters.targets(albums) { (folder, t) -> albumTitle(folder, t) } }
                            Box(Modifier.fillMaxSize()) {
                                AlbumGrid(albums, api, nav, grid)
                                AlphabetIndex(targets, albums.size) { grid.scrollToItem(it) }
                            }
                        }
                    }
                    "artistas" -> {
                        val names = remember(src, n) {
                            src.music.map { it.artistName() }.distinct().filter { n.isEmpty() || plain(it).contains(n) }.sortedWith(String.CASE_INSENSITIVE_ORDER)
                        }
                        if (names.isEmpty()) NoMatch(sectionQ)
                        else {
                            val listState = rememberLazyListState()
                            val targets = remember(names) { IndexLetters.targets(names) { it } }
                            Box(Modifier.fillMaxSize()) {
                                LazyColumn(state = listState, contentPadding = PaddingValues(bottom = 110.dp)) { itemsIndexed(names, key = { _, it -> it }) { _, name -> ArtistRow(name, nav) } }
                                AlphabetIndex(targets, names.size) { listState.scrollToItem(it) }
                            }
                        }
                    }
                    else -> {
                        val list = remember(src, n) {
                            src.music.filter { n.isEmpty() || plain(it.title).contains(n) || plain(it.artistName()).contains(n) || plain(it.album).contains(n) }
                                .sortedBy { it.title.lowercase() }
                        }
                        if (list.isEmpty()) NoMatch(sectionQ)
                        else {
                            val listState = rememberLazyListState()
                            val targets = remember(list) { IndexLetters.targets(list) { it.title } }
                            Box(Modifier.fillMaxSize()) {
                                LazyColumn(state = listState, contentPadding = PaddingValues(bottom = 110.dp)) {
                                    itemsIndexed(list, key = { _, it -> it.id }) { i, t -> SongRow(t, api, leadingArt = true, number = null, nav = nav) { nav.play(list, i, false) } }
                                }
                                AlphabetIndex(targets, list.size) { listState.scrollToItem(it) }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Aleatorio (sin fin) y Descargar todo, que dice «Descargando N %» mientras baja y «Descargado» al terminar. */
/**
 * Aleatorio y Descargar todo con el arranque liviano: las canciones se piden al tocar. Aleatorio toma 300 al azar
 * (suena horas sin pedir toda la biblioteca); Descargar todo sí las pide todas. Igual que en el iPhone.
 */
@Composable
private fun RemoteSectionButtons(api: Api, library: Library, nav: Nav, ids: Set<String>, atmos: Boolean) {
    if (!atmos && ids.isEmpty()) return
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember(api.baseUrl, api.authHeader, atmos) { mutableStateOf(false) }
    fun run(all: Boolean, use: (List<MediaItem>) -> Unit) {
        if (busy) return
        busy = true
        scope.launchOrSay(ctx) {
            try {
                val songs = if (atmos) api.catalogSongs("music", atmos = true) else api.songs(library, if (all) ids.toList() else ids.shuffled().take(300))
                if (songs.isNotEmpty() && sameSession(ctx, api)) use(songs)
            } finally { busy = false }
        }
    }
    val dls = cr.ticovibes.app.Downloads.list
    val have = remember(dls, ids) { dls.filter { it.state != "error" }.mapTo(HashSet()) { it.id } }
    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        TvButton(if (busy) "Preparando…" else "Aleatorio", Icons.Filled.Shuffle, primary = false, modifier = Modifier.weight(1f)) { run(false) { nav.shuffleAll(it) } }
        if (!atmos && ids.all { it in have }) TvButton("Descargado", Icons.Filled.DownloadDone, primary = false, modifier = Modifier.weight(1f)) { nav.openDownloads() }
        else TvButton("Descargar todo", Icons.Filled.Download, primary = false, modifier = Modifier.weight(1f)) {
            run(true) { songs -> songs.filter { it.id !in have }.let { if (it.isEmpty()) nav.openDownloads() else nav.download(it) } }
        }
    }
}

/** Las canciones de un género («Géneros por descubrir»). Igual que en el iPhone. */
@Composable
fun GenreScreen(genre: String, library: Library, api: Api, nav: Nav, offline: Boolean) {
    var legacy by remember(api.baseUrl, api.authHeader) { mutableStateOf(offline || !library.catalogOnly) }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Text(genre, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(vertical = 16.dp))
        if (!legacy) RemoteMusicPage(api, nav, "music", genre = genre) { legacy = true }
        else {
            val songs = remember(library, genre) { library.music.filter { genre in it.genres } }
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
                itemsIndexed(songs, key = { _, it -> it.id }) { i, t -> SongRow(t, api, leadingArt = true, number = null, nav = nav) { nav.play(songs, i, false) } }
            }
        }
    }
}

@Composable
private fun SectionButtons(songs: List<MediaItem>, nav: Nav, canDownload: Boolean) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        TvButton("Aleatorio", Icons.Filled.Shuffle, primary = false, modifier = Modifier.weight(1f)) { nav.shuffleAll(songs) }
        if (canDownload) {
            val dls = cr.ticovibes.app.Downloads.list
            val mine = songs.map { t -> dls.firstOrNull { it.id == t.id && it.state != "error" } }
            when {
                mine.all { it?.isDone == true } ->
                    TvButton("Descargado", Icons.Filled.DownloadDone, primary = false, modifier = Modifier.weight(1f)) { nav.openDownloads() }
                mine.all { it != null } -> {
                    val pct = (mine.sumOf { (it!!.progress * 100).toDouble() } / mine.size).toInt()
                    TvButton("Descargando $pct %", Icons.Filled.Download, primary = false, modifier = Modifier.weight(1f)) { nav.openDownloads() }
                }
                else -> TvButton("Descargar todo", Icons.Filled.Download, primary = false, modifier = Modifier.weight(1f)) {
                    nav.download(songs.filterIndexed { i, _ -> mine[i] == null })
                }
            }
        }
    }
}

@Composable
private fun EmptyMusic(title: String, text: String) {
    Column(Modifier.fillMaxWidth().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(6.dp))
        Text(text, color = CR.Texto2, textAlign = TextAlign.Center)
    }
}
