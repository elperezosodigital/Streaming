package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.automirrored.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.MyMusic
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.catalogDetails
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Playlist
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

// Playlists de cada usuario, igual que en el iPhone: Música → Playlists. Se crean con "Nueva playlist…"
// o desde el menú ⋮ de cualquier canción ("Agregar a una playlist…") y desde el botón de cada álbum.
// Lo agregado también entra a "Mi biblioteca".

fun songCount(n: Int) = if (n == 1) "1 canción" else "$n canciones"

/** Canciones de una playlist que existen en la biblioteca (por internet o tras un borrado, algunas pueden faltar). */
fun Library.songsOf(p: Playlist): List<MediaItem> {
    return p.songs.mapNotNull { byId(it) }.filter { it.isAudio }
}

/** Portada: las carátulas de 4 álbumes distintos en cuadrícula (o una sola si hay menos). */
@Composable
fun PlaylistCover(p: Playlist, library: Library, api: Api, size: Dp) {
    ResolveIds(api, library, remember(p.songs) { p.songs.take(12) })
    val covers = remember(p, library, library.revision) { library.songsOf(p).distinctBy { it.album ?: it.folder }.take(4) }
    val shape = RoundedCornerShape(6.dp)
    when {
        covers.size >= 4 -> Column(Modifier.size(size).clip(shape)) {
            for (row in covers.chunked(2)) Row(Modifier.weight(1f)) {
                for (t in row) Poster(t.album ?: t.folder, api.posterUrl(t), api, Modifier.weight(1f).fillMaxHeight(), Icons.Filled.MusicNote)
            }
        }
        covers.isNotEmpty() -> Poster(p.name, api.posterUrl(covers[0]), api, Modifier.size(size).clip(shape), Icons.AutoMirrored.Filled.QueueMusic)
        else -> Poster(p.name, null, api, Modifier.size(size).clip(shape), Icons.AutoMirrored.Filled.QueueMusic)
    }
}

/** Pedir un nombre (crear o cambiar el nombre de una playlist). */
@Composable
fun PlaylistNameDialog(title: String, initial: String, confirm: String, onDone: (String) -> Unit, onCancel: () -> Unit) {
    var name by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onCancel,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text(title) },
        text = { OutlinedTextField(name, { name = it }, singleLine = true, label = { Text("Nombre") }, keyboardActions = closeKeyboard(), modifier = Modifier.tvTypeOnClick()) },
        confirmButton = { TextButton({ name.trim().takeIf { it.isNotEmpty() }?.let(onDone) }, enabled = name.isNotBlank()) { Text(confirm) } },
        dismissButton = { TextButton(onCancel) { Text("Cancelar") } },
    )
}

@Composable
private fun NewPlaylistRow(size: Dp, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = onClick).padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(size).clip(RoundedCornerShape(6.dp)).background(CR.AzulPanel), Alignment.Center) {
            Icon(Icons.Filled.Add, null, tint = CR.Rojo, modifier = Modifier.size(28.dp))
        }
        Spacer(Modifier.width(14.dp))
        Text("Nueva playlist…", color = CR.Rojo, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun ImportPlaylistRow(size: Dp, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = onClick).padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(size).clip(RoundedCornerShape(6.dp)).background(CR.AzulPanel), Alignment.Center) {
            Icon(Icons.Filled.Download, null, tint = CR.Rojo, modifier = Modifier.size(28.dp))
        }
        Spacer(Modifier.width(14.dp))
        Column {
            Text("Importar playlist…", color = CR.Rojo, fontWeight = FontWeight.SemiBold)
            Text("Spotify, Apple Music, YouTube Music y más", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        }
    }
}

/**
 * Importar una playlist de otro servicio: se pega el enlace (o la lista de canciones) y el servidor la arma con lo
 * que ya está en TicoVibes; lo que falta se pide y entra solo a la playlist cuando llega. Igual que en el iPhone.
 */
@Composable
fun ImportPlaylistDialog(api: Api, onOpen: (String) -> Unit, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var url by remember { mutableStateOf("") }
    var text by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var pedir by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var result by remember { mutableStateOf<Api.ImportResult?>(null) }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("Importar playlist") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Spotify, Apple Music, YouTube Music, Amazon Music, TIDAL, Deezer, SoundCloud, Pandora, Qobuz o Audiomack. Debe ser pública.",
                    style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                OutlinedTextField(url, { url = it }, singleLine = true, label = { Text("Enlace de la playlist") }, keyboardActions = closeKeyboard(),
                    modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                Text("O pegue la lista: una canción por línea («Artista - Canción») o el CSV de tunemymusic.com o soundiiz.com.",
                    style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                OutlinedTextField(text, { text = it }, minLines = 3, maxLines = 6, label = { Text("Lista de canciones") },
                    modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                OutlinedTextField(name, { name = it }, singleLine = true, label = { Text("Nombre (opcional)") }, keyboardActions = closeKeyboard(),
                    modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Pedir las canciones que falten", Modifier.weight(1f))
                    Switch(pedir, { pedir = it }, colors = SwitchDefaults.colors(checkedTrackColor = CR.Rojo))
                }
                message?.let { Text(it, color = if (result == null && !busy) MaterialTheme.colorScheme.error else CR.Blanco) }
            }
        },
        confirmButton = {
            val r = result
            when {
                busy -> CircularProgressIndicator(Modifier.size(24.dp), color = CR.Rojo)
                r != null -> TextButton({ onClose(); onOpen(r.playlist.id) }) { Text("Abrir") }
                else -> TextButton({
                    busy = true; message = "Leyendo la playlist y buscando cada canción…"
                    scope.launch {
                        val u = url.trim()
                        runCatching { api.importPlaylist(u, if (u.isEmpty()) text else "", name.trim(), pedir) }
                            .onSuccess { res ->
                                result = res
                                MyMusic.reload(api)
                                if (res.found > 0) runCatching { MyMusic.songs = api.myMusic() }
                                message = buildString {
                                    append("${res.found} de ${res.total} canciones ya estaban en TicoVibes.")
                                    if (res.missing > 0) {
                                        append(if (res.missing == 1) " Falta 1" else " Faltan ${res.missing}")
                                        if (res.requested > 0) append(" (${res.requested} quedaron pedidas)")
                                        append("; se agregan solas cuando lleguen.")
                                    } else append(" ¡Están todas!")
                                }
                            }
                            .onFailure { e ->
                                message = if (e is cr.ticovibes.app.data.NotFoundException) "No encontré esa playlist. Revise que sea pública, o pegue la lista de canciones."
                                else e.message ?: "No se pudo importar"
                            }
                        busy = false
                    }
                }, enabled = url.isNotBlank() || text.isNotBlank()) { Text("Importar") }
            }
        },
        dismissButton = { if (!busy) TextButton(onClose) { Text("Cerrar") } },
    )
}

/** Pestaña Playlists dentro de Música. */
@Composable
fun PlaylistsList(library: Library, api: Api, nav: Nav, onSection: ((String?) -> Unit)? = null) {
    val scope = rememberCoroutineScope()
    var askName by remember { mutableStateOf(false) }
    var importing by remember { mutableStateOf(false) }
    // En el celular, las que están en una carpeta se ven dentro de la carpeta.
    val inFolders = if (onSection != null) cr.ticovibes.app.MusicaStore.folders.flatMap { it.playlists }.toSet() else emptySet()
    val lists = MyMusic.playlists.filter { it.id !in inFolders }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item { NewPlaylistRow(60.dp) { askName = true } }
        item { ImportPlaylistRow(60.dp) { importing = true } }
        // Carpetas de playlists y playlists inteligentes (con reglas, se actualizan solas).
        if (onSection != null) item { PlaylistExtrasRows(library, api, onSection) }
        item { DescribePlaylistRow { Ia.describe = true } } // IaUi.kt
        if (lists.isEmpty()) item {
            Column(Modifier.fillMaxWidth().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text("Todavía no tiene playlists", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text("Toque \"Nueva playlist…\", o en el menú ⋮ de una canción elija \"Agregar a una playlist…\".",
                    color = CR.Texto2, textAlign = TextAlign.Center)
            }
        }
        if (lists.isNotEmpty() && MyMusic.shared.isNotEmpty()) item { SectionTitle("Mis playlists") }
        items(lists, key = { it.id }) { p ->
            Row(
                Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { nav.openPlaylist(p.id) }
                    .padding(horizontal = 8.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PlaylistCover(p, library, api, 60.dp)
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f)) {
                    Text(p.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(songCount(if (library.catalogOnly) p.songs.size else library.songsOf(p).size), style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                }
                Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2)
            }
            HorizontalDivider(Modifier.padding(start = 82.dp), color = CR.AzulPanel)
        }
        // Las que otras personas comparten con la casa (como las colaborativas de Spotify): todos pueden agregar.
        if (MyMusic.shared.isNotEmpty()) item { SectionTitle("Compartidas por tus amigos") }
        items(MyMusic.shared, key = { "s" + it.id }) { p ->
            Row(
                Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { nav.openPlaylist(p.id) }
                    .padding(horizontal = 8.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PlaylistCover(p, library, api, 60.dp)
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f)) {
                    Text(p.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("De ${p.ownerName ?: "otra persona"} · ${songCount(if (library.catalogOnly) p.songs.size else library.songsOf(p).size)}", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                }
                Icon(Icons.Filled.Group, null, tint = CR.Texto2)
            }
            HorizontalDivider(Modifier.padding(start = 82.dp), color = CR.AzulPanel)
        }
    }
    if (askName) PlaylistNameDialog("Nueva playlist", "", "Crear", onDone = { name ->
        askName = false
        scope.launch { MyMusic.createPlaylist(api, name)?.let { nav.openPlaylist(it.id) } }
    }, onCancel = { askName = false })
    if (importing) ImportPlaylistDialog(api, onOpen = { nav.openPlaylist(it) }, onClose = { importing = false })
}

/** Una playlist: Reproducir, Aleatorio, Descargar, y en cada canción ⋮ con Subir, Bajar y Quitar. */
@Composable
fun PlaylistScreen(id: String, library: Library, api: Api, nav: Nav, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    val p = MyMusic.find(id)
    val own = MyMusic.isMine(id)
    val myName = cr.ticovibes.app.data.Prefs(androidx.compose.ui.platform.LocalContext.current).userName
    if (p == null) {
        Text("Esta playlist ya no existe.", color = CR.Texto2, modifier = Modifier.padding(24.dp))
        return
    }
    var resolved by remember(api.baseUrl, api.authHeader, id, p.songs) { mutableStateOf<List<MediaItem>?>(null) }
    var resolveError by remember(api.baseUrl, api.authHeader, id, p.songs) { mutableStateOf<String?>(null) }
    var retry by remember(api.baseUrl, api.authHeader, id, p.songs) { mutableIntStateOf(0) }
    LaunchedEffect(api.baseUrl, api.authHeader, id, p.songs, library.catalogOnly, retry) {
        if (!library.catalogOnly) return@LaunchedEffect
        resolved = null
        resolveError = null
        try {
            val rows = api.catalogDetails(p.songs)
            currentCoroutineContext().ensureActive()
            resolved = rows.filter { it.isAudio }
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            resolveError = e.message ?: "No se pudo abrir la playlist"
        }
    }
    if (library.catalogOnly && resolveError != null) {
        Column(Modifier.padding(16.dp)) {
            Text(resolveError.orEmpty())
            TvButton("Reintentar", Icons.Filled.Refresh) { retry++ }
        }
        return
    }
    if (library.catalogOnly && resolved == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        return
    }
    val songs = if (library.catalogOnly) resolved.orEmpty() else remember(p, library) { library.songsOf(p) }
    val displayLibrary = remember(library, songs) {
        if (library.catalogOnly) library.copy(items = library.items + songs) else library
    }
    var askName by remember { mutableStateOf(false) }
    var askDelete by remember { mutableStateOf(false) }
    val totalMin = songs.sumOf { it.durationSec } / 60
    fun move(i: Int, by: Int) {
        val order = songs.map { it.id }.toMutableList()
        val j = i + by
        if (j !in order.indices) return
        order.add(j, order.removeAt(i))
        scope.launch { MyMusic.changePlaylist(api, p.id, order = order) }
    }
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 18.dp).widthIn(max = 900.dp), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            Column(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                PlaylistCover(p, displayLibrary, api, 220.dp)
                Spacer(Modifier.height(14.dp))
                Text(p.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                Text(listOfNotNull(songCount(songs.size), totalMin.takeIf { it > 0 }?.let { if (it >= 60) "${it / 60} h ${it % 60} min" else "$it min" })
                    .joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                if (!own) Text("Playlist de ${p.ownerName ?: "otra persona"} · todos pueden agregar", color = CR.Rojo, style = MaterialTheme.typography.bodySmall)
                else if (p.shared) Text("Compartida con tus amigos", color = CR.Rojo, style = MaterialTheme.typography.bodySmall)
                if (p.pendingCount > 0) Text(
                    (if (p.pendingCount == 1) "1 canción todavía no está" else "${p.pendingCount} canciones todavía no están") +
                        " en TicoVibes" + (p.importedFrom?.let { " (de $it)" } ?: "") + ": se agregan solas cuando lleguen.",
                    style = MaterialTheme.typography.bodySmall, color = CR.Texto2, textAlign = TextAlign.Center)
                Spacer(Modifier.height(16.dp))
                if (songs.isNotEmpty()) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        TvButton("Reproducir", Icons.Filled.PlayArrow, primary = false, modifier = Modifier.weight(1f)) { nav.play(songs, 0, false) }
                        TvButton("Aleatorio", Icons.Filled.Shuffle, primary = false, modifier = Modifier.weight(1f)) { nav.play(songs.shuffled(), 0, false) }
                    }
                    if (!Device.isTv) {
                        val pending = songs.filter { t -> cr.ticovibes.app.Downloads.list.none { it.id == t.id && it.state != "error" } }
                        Spacer(Modifier.height(10.dp))
                        if (pending.isNotEmpty()) TvButton("Descargar playlist", Icons.Filled.Download, primary = false, modifier = Modifier.fillMaxWidth()) { nav.download(pending) }
                        else TvButton("Playlist descargada", Icons.Filled.DownloadDone, primary = false, modifier = Modifier.fillMaxWidth()) { nav.openDownloads() }
                    }
                } else {
                    Text("Esta playlist está vacía. En el menú ⋮ de una canción elija \"Agregar a una playlist…\", o use el botón de cada álbum.",
                        color = CR.Texto2, textAlign = TextAlign.Center)
                }
                Spacer(Modifier.height(10.dp))
                if (own) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        TvButton("Cambiar nombre", Icons.Filled.Edit, primary = false, modifier = Modifier.weight(1f)) { askName = true }
                        TvButton("Borrar playlist", Icons.Filled.Delete, primary = false, modifier = Modifier.weight(1f)) { askDelete = true }
                    }
                    // Mover a una carpeta y fijarla arriba en Música.
                    if (!Device.isTv) { Spacer(Modifier.height(10.dp)); PlaylistMusicaButtons(api, p) }
                    Spacer(Modifier.height(10.dp))
                    // Compartir con la casa: las demás personas la ven y pueden agregar canciones (no borrarla).
                    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.Group, null, tint = CR.Texto2)
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text("Compartir con mis amigos")
                            Text("Todos la ven y pueden agregar canciones", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                        }
                        Switch(p.shared, { v -> scope.launch { MyMusic.changePlaylist(api, p.id, share = v) } },
                            colors = SwitchDefaults.colors(checkedTrackColor = CR.Rojo))
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
        }
        itemsIndexed(songs, key = { _, it -> it.id }) { i, t ->
            val actions = buildList {
                if (i > 0) add(SongAction("Subir", Icons.Filled.ArrowUpward) { move(i, -1) })
                if (i < songs.lastIndex) add(SongAction("Bajar", Icons.Filled.ArrowDownward) { move(i, 1) })
                add(SongAction("Quitar de esta playlist", Icons.Filled.RemoveCircleOutline) { scope.launch { MyMusic.changePlaylist(api, p.id, remove = listOf(t.id)) } })
            }
            SongRow(t, api, leadingArt = true, number = null, nav = nav, extraMenu = actions) { nav.play(songs, i, false) }
            // En las compartidas: quién la agregó (como en Spotify).
            val who = p.addedByName[t.id]
            if (p.shared && who != null && who != myName)
                Text("Agregada por $who", style = MaterialTheme.typography.labelSmall, color = CR.Texto2, modifier = Modifier.padding(start = 66.dp, bottom = 4.dp))
        }
    }
    if (askName) PlaylistNameDialog("Cambiar nombre", p.name, "Guardar", onDone = { name ->
        askName = false
        if (name != p.name) scope.launch { MyMusic.changePlaylist(api, p.id, name = name) }
    }, onCancel = { askName = false })
    if (askDelete) AlertDialog(
        onDismissRequest = { askDelete = false },
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("¿Borrar la playlist “${p.name}”?") },
        text = { Text("Las canciones siguen en su biblioteca.") },
        confirmButton = { TextButton({ askDelete = false; onClose(); scope.launch { MyMusic.deletePlaylist(api, p.id) } }) { Text("Borrar playlist", color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton({ askDelete = false }) { Text("Cancelar") } },
    )
}

/** Elegir a qué playlist van una o varias canciones (o crear una nueva con ellas). */
@Composable
fun PlaylistPickerDialog(ids: List<String>, api: Api) {
    val scope = rememberCoroutineScope()
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var askName by remember { mutableStateOf(false) }
    val close = { MyMusic.pick = null }
    if (askName) {
        PlaylistNameDialog("Nueva playlist", "", "Crear", onDone = { name ->
            askName = false; close()
            scope.launch {
                val p = MyMusic.createPlaylist(api, name, ids)
                android.widget.Toast.makeText(ctx, if (p != null) "Agregado a “${p.name}”" else "No se pudo crear la playlist", android.widget.Toast.LENGTH_SHORT).show()
            }
        }, onCancel = { askName = false })
        return
    }
    AlertDialog(
        onDismissRequest = close,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text(if (ids.size == 1) "Agregar a una playlist" else "Agregar ${ids.size} canciones") },
        text = {
            LazyColumn(Modifier.heightIn(max = 420.dp)) {
                item { NewPlaylistRow(48.dp) { askName = true } }
                cr.ticovibes.app.Jam.code?.let { code ->
                    item {
                        Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) {
                            close(); cr.ticovibes.app.Jam.add(ids)
                            android.widget.Toast.makeText(ctx, "Agregado a Escuchar juntos", android.widget.Toast.LENGTH_SHORT).show()
                        }.padding(horizontal = 8.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Filled.Groups, null, tint = CR.Rojo, modifier = Modifier.size(28.dp))
                            Spacer(Modifier.width(14.dp))
                            Text("Agregar a Escuchar juntos ($code)", color = CR.Rojo, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
                items(MyMusic.playlists + MyMusic.shared, key = { it.id }) { p ->
                    val has = ids.all { it in p.songs }
                    Row(
                        Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) {
                            if (has) return@tvFocusable
                            close()
                            scope.launch {
                                val ok = MyMusic.changePlaylist(api, p.id, add = ids)
                                android.widget.Toast.makeText(ctx, if (ok) "Agregado a “${p.name}”" else "No se pudo agregar", android.widget.Toast.LENGTH_SHORT).show()
                            }
                        }.padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(Modifier.size(48.dp).clip(RoundedCornerShape(6.dp)).background(CR.AzulNoche), Alignment.Center) {
                            Icon(Icons.AutoMirrored.Filled.QueueMusic, null, tint = CR.Texto2)
                        }
                        Spacer(Modifier.width(14.dp))
                        Column(Modifier.weight(1f)) {
                            Text(p.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(if (has) "Ya está aquí" else if (!MyMusic.isMine(p.id)) "De ${p.ownerName ?: "otra persona"} · compartida" else songCount(p.songs.size), style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                        }
                        if (has) Icon(Icons.Filled.Check, null, tint = CR.Rojo)
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(close) { Text("Cancelar") } },
    )
}
