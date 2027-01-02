package cr.ticovibes.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.media3.common.Player
import cr.ticovibes.app.CloudQueue
import cr.ticovibes.app.FiestaMic
import cr.ticovibes.app.LyricsExtras
import cr.ticovibes.app.MusicaStore
import cr.ticovibes.app.MyMusic
import cr.ticovibes.app.data.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Pantallas de lo nuevo de la música (iguales al iPhone: UI/MusicaViews.swift, y a la web: musica.js).
// Botones rectangulares con esquinas pequeñas (TvButton), nada de pastillas.

private fun plural(n: Int, one: String, many: String) = "$n ${if (n == 1) one else many}"
private val MESES = listOf("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre")
private val LETRAS_DIA = listOf("D", "L", "K", "M", "J", "V", "S")
private fun dayParts(iso: String): Triple<Int, Int, Int>? = iso.split("-").mapNotNull { it.toIntOrNull() }.takeIf { it.size == 3 }?.let { Triple(it[0], it[1], it[2]) }
private fun dayText(iso: String) = dayParts(iso)?.let { (_, m, d) -> "$d de ${MESES[m - 1]}" } ?: iso
private fun weekLetter(iso: String): String {
    val (y, m, d) = dayParts(iso) ?: return ""
    val c = java.util.Calendar.getInstance().apply { set(y, m - 1, d) }
    return LETRAS_DIA[c.get(java.util.Calendar.DAY_OF_WEEK) - 1]
}
private fun secs(t: Double) = formatTime((t * 1000).toLong())
private fun songsFor(library: Library?, ids: List<String>): List<MediaItem> {
    val lib = library ?: cr.ticovibes.app.RemoteControl.library ?: return emptyList()
    return ids.mapNotNull { lib.byId(it) }.filter { it.isAudio }
}

/** Títulos de las secciones nuevas de Música (para la barra de arriba). */
fun musicaSectionTitle(section: String?): String? = when {
    section == null -> null
    section.startsWith("inteligente:") -> MusicaStore.smart.firstOrNull { it.id == section.removePrefix("inteligente:") }?.name ?: "Playlist inteligente"
    section.startsWith("carpeta:") -> MusicaStore.folders.firstOrNull { it.id == section.removePrefix("carpeta:") }?.name ?: "Carpeta"
    else -> null
}

/** A dónde vuelve «Atrás» desde una sección nueva (las de adentro de Playlists vuelven a Playlists). */
fun musicaSectionParent(section: String?): String? =
    if (section != null && (section.startsWith("inteligente:") || section.startsWith("carpeta:"))) "playlists" else null

/** Las secciones nuevas de Música. Devuelve false si [section] no es de aquí. */
@Composable
fun MusicaSection(section: String, library: Library, api: Api, nav: Nav, onSection: (String?) -> Unit): Boolean {
    when {
        section == "filas" -> QueuesScreen(library, api, nav)
        section == "fiesta" -> FiestaScreen(library, api)
        section == "semana" -> PeriodScreen("semana", library, api, nav)
        section == "mes" -> PeriodScreen("mes", library, api, nav)
        section == "hoy" -> OnThisDayScreen(library, api, nav)
        section.startsWith("inteligente:") -> SmartPlaylistScreen(section.removePrefix("inteligente:"), library, api, nav) { onSection("playlists") }
        section.startsWith("carpeta:") -> FolderScreen(section.removePrefix("carpeta:"), library, api, nav, onSection)
        else -> return false
    }
    return true
}

// ---------- Arriba de Música: «Seguir donde ibas» y lo fijado ----------

@Composable
fun MusicaHomeTop(library: Library, api: Api, nav: Nav, onSection: (String?) -> Unit) {
    val ctx = LocalContext.current
    LaunchedEffect(api.baseUrl, api.authHeader, library.catalogOnly) {
        val account = Prefs(ctx).userId
        CloudQueue.check(ctx)
        MusicaStore.loadPins(api) {
            Prefs(ctx).userId == account && Prefs(ctx).api().authHeader == api.authHeader &&
                Prefs(ctx).api().baseUrl == api.baseUrl
        }
    }
    Column(Modifier.fillMaxWidth().padding(bottom = 6.dp)) {
        CloudQueue.offer?.let { c ->
            Column(Modifier.fillMaxWidth().padding(vertical = 6.dp).background(CR.AzulPanel, RoundedCornerShape(10.dp)).padding(14.dp)) {
                Text("Seguir donde ibas en ${c.device ?: "otro aparato"}", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                Text("${c.title ?: "Música"}${c.artist?.let { " — $it" } ?: ""} · ${secs(c.position ?: 0.0)} · ${plural(c.count ?: c.ids.size, "canción", "canciones")} en la fila",
                    style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TvButton("Seguir aquí", Icons.Filled.PlayArrow) { CloudQueue.resume(ctx, c) { list, i -> nav.play(list, i, false) } }
                    TvButton("Ahora no", null, primary = false) { CloudQueue.dismiss(ctx) }
                }
            }
        }
        if (MusicaStore.pins.isNotEmpty()) {
            SectionTitle("Fijados")
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                MusicaStore.pins.forEach { pin -> PinCard(pin, library, api, nav, onSection) }
            }
        }
    }
}

/** Resuelve una clave antigua de pin sólo al abrirla; no descarga todo el catálogo en Inicio. */
private suspend fun resolveMusicPin(api: Api, pin: MusicPin): String? {
    val artist = pin.type == "artista"
    val prefix = if (artist) "artist_" else "album_"
    if (pin.id.startsWith(prefix) && pin.id.matches(Regex(prefix + "[A-Za-z0-9_-]+"))) return pin.id
    val view = if (artist) "artists" else "albums"
    for (attempt in 0..1) {
        var offset = 0
        var snapshot: String? = null
        val matches = mutableSetOf<String>()
        try {
            while (true) {
                val page = api.catalogPage(view, offset, snapshot, q = pin.name, limit = 120)
                currentCoroutineContext().ensureActive()
                for (row in page.rows) {
                    val id = row.getString("id")
                    if (artist) {
                        if (row.optString("name").equals(pin.id, ignoreCase = true)) return id
                    } else if (row.optString("title").equals(pin.name, ignoreCase = true)) {
                        val oldKey = "a|${row.optString("artist")}|${row.optString("title")}"
                        if (pin.id.startsWith("a|") && oldKey.equals(pin.id, ignoreCase = true)) return id
                        if (pin.id.startsWith("d|")) {
                            val first = api.catalogPage("tracks", id = id, limit = 1).rows.firstOrNull()
                            currentCoroutineContext().ensureActive()
                            if (first != null && pin.id == "d|${first.optString("folder")}") matches.add(id)
                        } else if (!pin.id.startsWith("a|")) matches.add(id)
                    }
                }
                offset = page.nextOffset ?: break
                snapshot = page.snapshot
            }
            return matches.singleOrNull()
        } catch (e: ApiHttpException) {
            if (e.status != 409 || attempt == 1) throw e
        }
    }
    return null
}

@Composable
private fun PinCard(pin: MusicPin, library: Library, api: Api, nav: Nav, onSection: (String?) -> Unit) {
    val album = remember(pin, library) { if (pin.type == "album") library.albums.entries.firstOrNull { it.value.first().webAlbumKey == pin.id } else null }
    val playlist = if (pin.type == "playlist") MyMusic.find(pin.id) else null
    val scope = rememberCoroutineScope()
    var busy by remember(api.baseUrl, api.authHeader, pin.key) { mutableStateOf(false) }
    var error by remember(api.baseUrl, api.authHeader, pin.key) { mutableStateOf(false) }
    Column(Modifier.width(130.dp).tvFocusable(RoundedCornerShape(8.dp)) {
        if (library.catalogOnly && (pin.type == "album" || pin.type == "artista")) {
            if (!busy) scope.launch {
                busy = true
                error = false
                try {
                    val id = resolveMusicPin(api, pin)
                    currentCoroutineContext().ensureActive()
                    if (id == null) error = true
                    else if (pin.type == "album") nav.openAlbum(id) else nav.openArtist(id)
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { error = true }
                finally { busy = false }
            }
        } else when (pin.type) {
            "album" -> album?.let { nav.openAlbum(it.key) }
            "artista" -> nav.openArtist(pin.id)
            "playlist" -> nav.openPlaylist(pin.id)
            else -> onSection("inteligente:${pin.id}")
        }
    }) {
        val shape = RoundedCornerShape(8.dp)
        when {
            album != null -> Poster(pin.name, api.posterUrl(album.value.first()), api, Modifier.size(130.dp).clip(shape), Icons.Filled.Album)
            playlist != null -> PlaylistCover(playlist, library, api, 130.dp)
            else -> Box(Modifier.size(130.dp).background(CR.AzulPanel, shape), Alignment.Center) {
                if (pin.type == "artista") Text(pin.name.take(1).uppercase(), fontSize = 40.sp, fontWeight = FontWeight.Bold, color = CR.Texto2)
                else Icon(Icons.Filled.AutoAwesome, null, Modifier.size(44.dp), tint = CR.Texto2)
            }
        }
        Spacer(Modifier.height(4.dp))
        Text(pin.name, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(when (pin.type) { "album" -> "Álbum"; "artista" -> "Artista"; "playlist" -> "Playlist"; else -> "Playlist inteligente" },
            style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        if (busy) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
        if (error) Text("No se pudo abrir", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    }
}

/** «Fijar arriba» / «Quitar de arriba» (hasta 6, como en Spotify). */
@Composable
fun PinButton(api: Api, pin: MusicPin, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { if (MusicaStore.pins.isEmpty()) MusicaStore.loadPins(api) }
    val on = MusicaStore.isPinned(pin)
    TvButton(if (on) "Quitar de arriba" else "Fijar arriba", Icons.Filled.PushPin, primary = false, modifier = modifier) {
        scope.launch { error = MusicaStore.togglePin(api, pin) }
    }
    error?.let { e ->
        AlertDialog(onDismissRequest = { error = null }, containerColor = CR.AzulPanel, shape = RoundedCornerShape(8.dp),
            title = { Text("No se pudo") }, text = { Text(e) }, confirmButton = { TvButton("OK", null) { error = null } })
    }
}

// ---------- Filas anteriores ----------

@Composable
fun QueuesScreen(library: Library, api: Api, nav: Nav) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<CloudQueues?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        runCatching { api.cloudQueues(CloudQueue.deviceId(ctx)) }.onSuccess { data = it; failed = false }.onFailure { failed = true }
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item { Text("Lo que venías escuchando, en este y en tus otros aparatos (las últimas 10 filas).", color = CR.Texto2, modifier = Modifier.padding(8.dp)) }
        val d = data
        if (failed) item { Text("No se pudo cargar.", color = CR.Texto2, modifier = Modifier.padding(8.dp)) }
        if (d != null && d.cola == null && d.colas.isEmpty()) item { Text("Todavía no hay filas guardadas. Ponga música y aquí aparece.", color = CR.Texto2, modifier = Modifier.padding(8.dp)) }
        d?.cola?.let { c ->
            item { SectionTitle("La de ahora") }
            item { QueueRow(c, null, api) { CloudQueue.resume(ctx, c) { list, i -> nav.play(list, i, false) } } }
        }
        if (d != null && d.colas.isNotEmpty()) item { SectionTitle("Antes") }
        if (d != null) itemsIndexed(d.colas) { i, c ->
            QueueRow(c, i, api) {
                scope.launch {
                    runCatching { api.restoreCloudQueue(i, CloudQueue.deviceId(ctx)) }.onSuccess { back -> CloudQueue.resume(ctx, back) { list, k -> nav.play(list, k, false) } }
                }
            }
        }
    }
}

@Composable
private fun QueueRow(c: CloudQueueState, i: Int?, api: Api, onClick: () -> Unit) {
    val cur = c.ids.getOrNull(c.index) ?: c.ids.firstOrNull()
    val at = c.at?.let { java.text.SimpleDateFormat("d MMM, h:mm a", java.util.Locale("es", "CR")).format(java.util.Date(it.toLong())) } ?: ""
    Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = onClick).padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Poster(c.title ?: "", cur?.let { "${api.baseUrl}/art/$it" }, api, Modifier.size(48.dp).clip(RoundedCornerShape(6.dp)), Icons.Filled.MusicNote)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text("${c.title ?: "Música"}${c.artist?.let { " — $it" } ?: ""}", maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("${plural(c.count ?: c.ids.size, "canción", "canciones")} · ${c.device ?: ""} · $at", style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
        }
        Text(if (i == null) "Seguir" else "Volver a esta", color = CR.Rojo, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodySmall)
    }
}

// ---------- «⋯» en Reproduciendo: calificar, posponer, excluir; marcador en libros y podcasts ----------

@Composable
fun NowPlayingMore(player: Player, api: Api, songId: String?, listen: Boolean, lyrics: Boolean = false) {
    // Con la letra abierta, el menú trae también Traducir y Pronunciación (pedido de Hernan, 2026-12-31).
    var canTranslate by remember { mutableStateOf(true) }
    LaunchedEffect(songId, lyrics) { if (lyrics && songId != null) canTranslate = api.canTranslate(songId) }
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var bookmarkAt by remember { mutableStateOf<Double?>(null) }
    fun act(f: suspend () -> String) { open = false; scope.launch { message = runCatching { f() }.getOrElse { it.message ?: "No se pudo" } } }
    Box {
        Box(Modifier.size(48.dp).tvFocusable(CircleShape, grow = 1.12f) {
            if (listen) bookmarkAt = player.currentPosition / 1000.0 else open = true
        }, Alignment.Center) {
            Icon(if (listen) Icons.Filled.BookmarkAdd else Icons.Filled.MoreHoriz, if (listen) "Marcador con nota" else "Más", Modifier.size(26.dp), tint = CR.Texto2)
        }
        if (!listen && songId != null) DropdownMenu(open, { open = false }) {
            if (lyrics) {
                @Composable fun toggle(label: String, icon: androidx.compose.ui.graphics.vector.ImageVector, mode: String) =
                    DropdownMenuItem({ Text(label) }, { open = false; scope.launch { LyricsExtras.toggle(api, mode, songId) } },
                        leadingIcon = { Icon(icon, null) }, enabled = !LyricsExtras.busy,
                        trailingIcon = if (LyricsExtras.mode == mode) ({ Icon(Icons.Filled.Check, "Prendido") }) else null)
                if (canTranslate) toggle("Traducir", Icons.Filled.Translate, "traduccion")
                toggle("Pronunciación", Icons.Filled.RecordVoiceOver, "pronunciacion")
                HorizontalDivider()
            }
            DropdownMenuItem({ Text("Me encanta") }, { act { api.rate(songId, 2); "Guardado: me encanta." } }, leadingIcon = { Icon(Icons.Filled.Favorite, null) })
            DropdownMenuItem({ Text("Me gusta") }, { act { api.rate(songId, 1); "Guardado: me gusta." } }, leadingIcon = { Icon(Icons.Filled.ThumbUp, null) })
            DropdownMenuItem({ Text("No me gusta") }, { act { api.rate(songId, -1); "Guardado: no me gusta." } }, leadingIcon = { Icon(Icons.Filled.ThumbDown, null) })
            HorizontalDivider()
            DropdownMenuItem({ Text("Posponer 30 días") }, { act { api.snooze(songId); "Pospuesta: no sale en tus mezclas ni en el autoplay por 30 días." } },
                leadingIcon = { Icon(Icons.Filled.Snooze, null) })
            DropdownMenuItem({ Text("Excluir esta escucha de mis gustos") }, { act { api.excludePlay(songId); "Esta escucha ya no cuenta para tus gustos ni tu resumen." } },
                leadingIcon = { Icon(Icons.Filled.VisibilityOff, null) })
        }
    }
    message?.let { m ->
        AlertDialog(onDismissRequest = { message = null }, containerColor = CR.AzulPanel, shape = RoundedCornerShape(8.dp),
            title = { Text("Listo") }, text = { Text(m) }, confirmButton = { TvButton("OK", null) { message = null } })
    }
    bookmarkAt?.let { t -> BookmarkDialog(player, api, t) { bookmarkAt = null } }
}

@Composable
private fun BookmarkDialog(player: Player, api: Api, at: Double, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    val m = player.currentMediaItem
    val key = m?.mediaMetadata?.extras?.getString("listen")
    if (m == null || key == null) { LaunchedEffect(Unit) { onClose() }; return }
    val track = m.mediaId.split(":").takeIf { it.size == 3 && it[0] == "bk" }?.get(2)?.toIntOrNull()
    val title = m.mediaMetadata.title?.toString() ?: ""
    var note by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onClose, containerColor = CR.AzulPanel, shape = RoundedCornerShape(8.dp),
        title = { Text("Marcador") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("$title · en ${secs(at)}", color = CR.Texto2)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(note, { note = it }, placeholder = { Text("Nota (opcional): qué pasa aquí, una frase que le gustó…") },
                    minLines = 3, modifier = Modifier.fillMaxWidth())
                error?.let { Text(it, color = CR.Rojo) }
                Spacer(Modifier.height(10.dp))
                Text("Marcadores de esto", fontWeight = FontWeight.Bold)
                BookmarkList(api, key = key) { bm ->
                    onClose()
                    if (bm.track != null && track != bm.track) {
                        val i = (0 until player.mediaItemCount).firstOrNull { player.getMediaItemAt(it).mediaId.endsWith(":${bm.track}") && player.getMediaItemAt(it).mediaMetadata.extras?.getString("listen") == bm.key }
                        if (i != null) player.seekTo(i, (bm.t * 1000).toLong()) else player.seekTo((bm.t * 1000).toLong())
                    } else player.seekTo((bm.t * 1000).toLong())
                }
            }
        },
        confirmButton = {
            TvButton("Guardar", null) {
                scope.launch {
                    runCatching { api.addBookmark(key, at, track, note, title) }.onSuccess { onClose() }.onFailure { error = it.message }
                }
            }
        },
        dismissButton = { TvButton("Cancelar", null, primary = false) { onClose() } },
    )
}

/** Los marcadores de un libro o episodio (o todos los de un podcast con [prefix]). */
@Composable
fun BookmarkList(api: Api, key: String? = null, prefix: String? = null, play: (ListenBookmark) -> Unit) {
    val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf<List<ListenBookmark>>(emptyList()) }
    var loaded by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<ListenBookmark?>(null) }
    LaunchedEffect(key, prefix) {
        val all = runCatching { api.bookmarks(key) }.getOrDefault(emptyList())
        list = if (prefix != null) all.filter { it.key.startsWith(prefix) } else all
        loaded = true
    }
    Column(Modifier.fillMaxWidth()) {
        if (loaded && list.isEmpty()) Text("Todavía no hay marcadores.", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        list.forEach { bm ->
            Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp)) { play(bm) }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("${secs(bm.t)} · ${bm.title ?: ""}", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    bm.note?.takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = CR.Texto2) }
                }
                IconButton({ editing = bm }) { Icon(Icons.Filled.Edit, "Nota", tint = CR.Texto2) }
                IconButton({ scope.launch { runCatching { api.deleteBookmark(bm.id) }; list = list.filter { it.id != bm.id } } }) { Icon(Icons.Filled.Delete, "Borrar", tint = CR.Texto2) }
            }
        }
    }
    editing?.let { bm ->
        var text by remember(bm.id) { mutableStateOf(bm.note ?: "") }
        AlertDialog(onDismissRequest = { editing = null }, containerColor = CR.AzulPanel, shape = RoundedCornerShape(8.dp),
            title = { Text("Nota del marcador") },
            text = { OutlinedTextField(text, { text = it }, modifier = Modifier.fillMaxWidth()) },
            confirmButton = {
                TvButton("Guardar", null) {
                    editing = null
                    scope.launch { runCatching { api.editBookmark(bm.id, text) }.onSuccess { out -> list = list.map { if (it.id == out.id) out else it } } }
                }
            },
            dismissButton = { TvButton("Cancelar", null, primary = false) { editing = null } })
    }
}

// ---------- Meta diaria y podcasts guardados en el server ----------

@Composable
fun ListenGoalCard(api: Api) {
    val scope = rememberCoroutineScope()
    var goal by remember { mutableStateOf<ListenGoal?>(null) }
    var open by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { goal = runCatching { api.listenGoal() }.getOrNull() }
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp).background(CR.AzulPanel, RoundedCornerShape(10.dp)).padding(12.dp)) {
        val g = goal
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(if (g != null && g.goal > 0) (if (g.doneToday) "✓ Meta de hoy cumplida" else "Hoy: ${g.today} de ${g.goal} minutos") else "Meta diaria",
                fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            Box {
                Text(g?.let { if (it.goal > 0) "${it.goal} min" else "Sin meta" } ?: "…", color = CR.Rojo,
                    modifier = Modifier.tvFocusable(RoundedCornerShape(6.dp)) { open = true }.padding(6.dp))
                DropdownMenu(open, { open = false }) {
                    listOf(0, 10, 15, 20, 30, 45, 60, 90, 120).forEach { m ->
                        DropdownMenuItem({ Text(if (m == 0) "Sin meta" else "$m minutos al día") }, {
                            open = false
                            scope.launch { runCatching { api.setListenGoal(m) }.onSuccess { goal = it } }
                        })
                    }
                }
            }
        }
        if (g != null && g.goal > 0) {
            Text(if (g.streak > 0) "🔥 ${plural(g.streak, "día", "días")} seguidos" else "Empiece su racha hoy", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            Spacer(Modifier.height(6.dp))
            Box(Modifier.fillMaxWidth().height(8.dp).background(CR.AzulNoche, RoundedCornerShape(3.dp))) {
                Box(Modifier.fillMaxWidth((g.today.toFloat() / maxOf(1, g.goal)).coerceIn(0f, 1f)).fillMaxHeight().background(CR.Rojo, RoundedCornerShape(3.dp)))
            }
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                g.week.forEach { d ->
                    Box(Modifier.size(28.dp).background(if (d.done) CR.Rojo else CR.AzulNoche, RoundedCornerShape(4.dp)), Alignment.Center) {
                        Text(weekLetter(d.date), fontWeight = FontWeight.Bold, fontSize = 12.sp, color = if (d.done) CR.OnAcento else CR.Texto2)
                    }
                }
            }
        } else {
            Text("Póngase una meta de minutos al día escuchando libros o podcasts y lleve la racha.", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        }
    }
}

@Composable
fun PodcastAutoToggle(api: Api, feedId: String) {
    val scope = rememberCoroutineScope()
    var on by remember { mutableStateOf(true) }
    var saved by remember { mutableIntStateOf(0) }
    var ready by remember { mutableStateOf(false) }
    LaunchedEffect(feedId) {
        runCatching { api.podcastAutos() }.getOrNull()?.firstOrNull { it.id == feedId }?.let { on = it.auto; saved = it.downloaded }
        ready = true
    }
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("Guardar el episodio nuevo en el server")
            Text(if (saved > 0) "${plural(saved, "episodio guardado", "episodios guardados")}: suenan sin esperar." else "Así suena sin esperar, aunque el internet falle.",
                style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        }
        Switch(on, { v -> on = v; scope.launch { runCatching { api.setPodcastAuto(feedId, v) } } }, enabled = ready,
            colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
    }
}

// ---------- Resumen de la semana, el mes y «un día como hoy» ----------

/** Los botones del resumen anual para ver la semana, el mes o «un día como hoy». */
@Composable
fun ResumenTabs(onOpen: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        TvButton("La semana", Icons.Filled.CalendarViewWeek, primary = false) { onOpen("semana") }
        TvButton("El mes", Icons.Filled.CalendarMonth, primary = false) { onOpen("mes") }
        TvButton("Un día como hoy", Icons.Filled.Cake, primary = false) { onOpen("hoy") }
    }
}

@Composable
fun PeriodScreen(kind: String, library: Library?, api: Api, nav: Nav) {
    var back by remember { mutableIntStateOf(0) }
    var data by remember { mutableStateOf<PeriodSummary?>(null) }
    var failed by remember { mutableStateOf(false) }
    val withSongs = rememberWithSongs(api, library)
    LaunchedEffect(back) { runCatching { api.periodSummary(kind, back) }.onSuccess { data = it; failed = false }.onFailure { failed = true } }
    val r = data
    if (r == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { if (failed) Text("No se pudo cargar.", color = CR.Texto2) else CircularProgressIndicator(color = CR.Dorado) }
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(8.dp, 8.dp, 8.dp, 110.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { Text(r.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold) }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                TvButton(if (kind == "mes") "Mes anterior" else "Semana anterior", Icons.Filled.ChevronLeft, primary = false) { back++ }
                if (back > 0) TvButton(if (kind == "mes") "Mes siguiente" else "Semana siguiente", Icons.Filled.ChevronRight, primary = false) { back-- }
            }
        }
        if (!r.complete) item { Text(if (kind == "mes") "Este mes todavía no termina." else "Esta semana todavía no termina.", style = MaterialTheme.typography.bodySmall, color = CR.Texto2) }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) { Stat(r.minutes, "minutos", Modifier.weight(1f)); Stat(r.plays, "reproducciones", Modifier.weight(1f)) }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) { Stat(r.songs, "canciones distintas", Modifier.weight(1f)); Stat(r.artists, "artistas", Modifier.weight(1f)) }
            }
        }
        item {
            val maxM = maxOf(1, r.days.maxOfOrNull { it.minutes } ?: 1)
            Row(Modifier.fillMaxWidth().height(120.dp), horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.Bottom) {
                r.days.forEach { d ->
                    Column(Modifier.weight(1f).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Bottom) {
                        Box(Modifier.fillMaxWidth().height((100f * d.minutes / maxM).coerceAtLeast(2f).dp).background(CR.Rojo, RoundedCornerShape(2.dp)))
                        Text(if (kind == "mes") "${dayParts(d.date)?.third ?: ""}" else weekLetter(d.date), fontSize = 9.sp, color = CR.Texto2)
                    }
                }
            }
        }
        r.bestDay?.takeIf { it.minutes > 0 }?.let { b -> item { Text("El día que más escuchó: ${dayText(b.date)} (${b.minutes} min).", style = MaterialTheme.typography.bodySmall, color = CR.Texto2) } }
        if (r.plays == 0) item { Text("No hubo música en este tiempo.", color = CR.Texto2) }
        else {
            item { Text("Lo que más sonó", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
            item { TvButton("Escuchar el top", Icons.Filled.PlayArrow) { withSongs(r.topSongs.map { it.id }) { nav.play(it, 0, false) } } }
            item { TopSongRows(r.topSongs, library, api, nav) }
            if (r.topArtists.isNotEmpty()) {
                item { Text("Artistas", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
                item { Column { r.topArtists.forEach { a -> Text("${a.name} · ${plural(a.plays, "vez", "veces")}") } } }
            }
            if (r.topAlbums.isNotEmpty()) {
                item { Text("Álbumes", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
                item { Column { r.topAlbums.forEach { a -> Text("${a.name} — ${a.artist ?: ""} · ${plural(a.plays, "vez", "veces")}") } } }
            }
        }
    }
}

@Composable
private fun Stat(n: Int, label: String, modifier: Modifier) {
    Column(modifier.background(CR.AzulPanel, RoundedCornerShape(8.dp)).padding(10.dp)) {
        Text(String.format(java.util.Locale("es", "CR"), "%,d", n), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        Text(label, style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
    }
}

@Composable
private fun TopSongRows(songs: List<PeriodSong>, library: Library?, api: Api, nav: Nav) {
    val withSongs = rememberWithSongs(api, library)
    Column {
        songs.forEachIndexed { i, s ->
            Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) {
                withSongs(songs.drop(i).map { it.id }) { nav.play(it, 0, false) }
            }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Poster(s.title, "${api.baseUrl}/art/${s.id}", api, Modifier.size(40.dp).clip(RoundedCornerShape(4.dp)), Icons.Filled.MusicNote)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text("${i + 1}. ${s.title}", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(s.artist ?: "", style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
                }
                Text(plural(s.plays, "vez", "veces"), style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            }
        }
    }
}

@Composable
fun OnThisDayScreen(library: Library?, api: Api, nav: Nav) {
    val withSongs = rememberWithSongs(api, library)
    var data by remember { mutableStateOf<OnThisDay?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { runCatching { api.onThisDay() }.onSuccess { data = it }.onFailure { failed = true } }
    val r = data
    if (r == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { if (failed) Text("No se pudo cargar.", color = CR.Texto2) else CircularProgressIndicator(color = CR.Dorado) }
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(8.dp, 8.dp, 8.dp, 110.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { Text("Un día como hoy · ${dayText(r.date)}", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold) }
        if (r.years.isEmpty() && r.albums.isEmpty()) item { Text("Todavía no hay recuerdos de esta fecha. ¡Vuelva el otro año!", color = CR.Texto2) }
        r.years.forEach { y ->
            item { Text("Hace ${plural(y.ago, "año", "años")} (${y.year})", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
            item { Text("Escuchó ${plural(y.minutes, "minuto", "minutos")} ese día.", style = MaterialTheme.typography.bodySmall, color = CR.Texto2) }
            if (y.songs.isNotEmpty()) {
                item { TvButton("Escuchar lo de ese día", Icons.Filled.PlayArrow) { withSongs(y.songs.map { it.id }) { nav.play(it, 0, false) } } }
                item { TopSongRows(y.songs, library, api, nav) }
            }
        }
        if (r.albums.isNotEmpty()) {
            item { Text("🎂 Álbumes que cumplen años hoy", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
            r.albums.forEach { a ->
                item {
                    Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) {
                        withSongs(a.songs) { nav.play(it, 0, false) }
                    }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Poster(a.album, "${api.baseUrl}/art/${a.cover}", api, Modifier.size(56.dp).clip(RoundedCornerShape(6.dp)), Icons.Filled.Album)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(a.album, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${a.artist} · cumple ${plural(a.years, "año", "años")}", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                        }
                        Icon(Icons.Filled.PlayArrow, null, tint = CR.Rojo)
                    }
                }
            }
        }
    }
}

// ---------- Álbumes completos al azar ----------

/** Cada álbum completo y en su orden, con los álbumes en desorden. */
@Composable
fun AlbumShuffleButton(api: Api, nav: Nav, mine: Boolean, modifier: Modifier = Modifier, catalogOnly: Boolean = false) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var busy by remember(api.baseUrl, api.authHeader, mine) { mutableStateOf(false) }
    var error by remember(api.baseUrl, api.authHeader, mine) { mutableStateOf(false) }
    Column(modifier) {
        TvButton(if (busy) "Preparando álbumes…" else "Álbumes completos al azar",
            Icons.Filled.LibraryMusic, primary = false, modifier = Modifier.fillMaxWidth()) {
            if (!busy) scope.launch {
                busy = true
                error = false
                val account = Prefs(context).userId
                try {
                    val ids = api.albumShuffle(mine)
                    val songs = if (catalogOnly)
                        api.catalogDetails(ids).filter { it.isAudio }
                    else songsFor(null, ids)
                    currentCoroutineContext().ensureActive()
                    if (Prefs(context).userId == account && Prefs(context).api().authHeader == api.authHeader &&
                        Prefs(context).api().baseUrl == api.baseUrl && songs.isNotEmpty()) nav.play(songs, 0, false)
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { error = true }
                finally { busy = false }
            }
        }
        if (error) Text("No se pudieron preparar los álbumes.", color = MaterialTheme.colorScheme.error,
            style = MaterialTheme.typography.bodySmall)
    }
}

// ---------- Playlists inteligentes y carpetas (en la lista de Playlists) ----------

/** Las carpetas, las inteligentes y los botones para crearlas, arriba de la lista de playlists. */
@Composable
fun PlaylistExtrasRows(library: Library, api: Api, onSection: (String?) -> Unit) {
    val scope = rememberCoroutineScope()
    var creating by remember { mutableStateOf(false) }
    var askFolder by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { MusicaStore.loadFolders(api); MusicaStore.loadSmart(api) }
    Column(Modifier.fillMaxWidth()) {
        ExtraRow(Icons.Filled.AutoAwesome, "Nueva playlist inteligente…", "Con reglas: género, año, BPM, tono, calificación… se actualiza sola", accent = true) { creating = true }
        ExtraRow(Icons.Filled.CreateNewFolder, "Nueva carpeta…", "Para ordenar sus playlists", accent = true) { askFolder = true }
        MusicaStore.folders.forEach { f ->
            ExtraRow(Icons.Filled.Folder, f.name, plural(f.playlists.size, "playlist", "playlists")) { onSection("carpeta:${f.id}") }
        }
        MusicaStore.smart.forEach { p ->
            ExtraRow(Icons.Filled.AutoAwesome, p.name, plural(p.count ?: 0, "canción", "canciones")) { onSection("inteligente:${p.id}") }
        }
    }
    if (creating) SmartEditorDialog(api, null, onSaved = { onSection("inteligente:${it.id}") }) { creating = false }
    if (askFolder) PlaylistNameDialog("Nueva carpeta", "", "Crear", onDone = { name ->
        askFolder = false
        if (name.isNotBlank()) scope.launch { MusicaStore.createFolder(api, name.trim()) }
    }, onCancel = { askFolder = false })
}

@Composable
private fun ExtraRow(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, sub: String, accent: Boolean = false, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = onClick).padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(60.dp).background(CR.AzulPanel, RoundedCornerShape(6.dp)), Alignment.Center) {
            Icon(icon, null, Modifier.size(28.dp), tint = if (accent) CR.Rojo else CR.Texto2)
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(title, color = if (accent) CR.Rojo else CR.Blanco, fontWeight = if (accent) FontWeight.Bold else FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(sub, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 2)
        }
        if (!accent) Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2)
    }
    HorizontalDivider(Modifier.padding(start = 82.dp), color = CR.AzulPanel)
}

@Composable
fun SmartPlaylistScreen(id: String, library: Library, api: Api, nav: Nav, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var data by remember(api.baseUrl, api.authHeader, id) { mutableStateOf<Pair<SmartPlaylist, List<String>>?>(null) }
    var failed by remember(api.baseUrl, api.authHeader, id) { mutableStateOf(false) }
    var editing by remember { mutableStateOf(false) }
    var askDelete by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    val context = LocalContext.current
    LaunchedEffect(api.baseUrl, api.authHeader, id, reload) {
        data = null
        failed = false
        val account = Prefs(context).userId
        if (MusicaStore.smartOptions == null) MusicaStore.loadSmart(api) {
            Prefs(context).userId == account && Prefs(context).api().authHeader == api.authHeader &&
                Prefs(context).api().baseUrl == api.baseUrl
        }
        try {
            val next = api.smartPlaylist(id)
            currentCoroutineContext().ensureActive()
            if (Prefs(context).userId == account && Prefs(context).api().authHeader == api.authHeader &&
                Prefs(context).api().baseUrl == api.baseUrl) data = next
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { failed = true }
    }
    val d = data
    if (d == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) {
            if (failed) Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text("No se pudo cargar la playlist.", color = CR.Texto2)
                TvButton("Reintentar", Icons.Filled.Refresh) { reload++ }
            } else CircularProgressIndicator(color = CR.Dorado)
        }
        return
    }
    val (p, ids) = d
    var remoteSongs by remember(api.baseUrl, api.authHeader, id, ids) { mutableStateOf<List<MediaItem>?>(null) }
    var remoteError by remember(api.baseUrl, api.authHeader, id, ids) { mutableStateOf<String?>(null) }
    var retrySongs by remember(api.baseUrl, api.authHeader, id, ids) { mutableIntStateOf(0) }
    LaunchedEffect(api.baseUrl, api.authHeader, id, ids, library.catalogOnly, retrySongs) {
        if (!library.catalogOnly) return@LaunchedEffect
        remoteSongs = null
        remoteError = null
        try {
            val rows = api.catalogDetails(ids)
            currentCoroutineContext().ensureActive()
            remoteSongs = rows.filter { it.isAudio }
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            remoteError = e.message ?: "No se pudo abrir la playlist"
        }
    }
    if (library.catalogOnly && remoteError != null) {
        Column(Modifier.padding(16.dp)) {
            Text(remoteError.orEmpty())
            TvButton("Reintentar", Icons.Filled.Refresh) { retrySongs++ }
        }
        return
    }
    if (library.catalogOnly && remoteSongs == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        return
    }
    val songs = if (library.catalogOnly) remoteSongs.orEmpty() else remember(ids, library) { songsFor(library, ids) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            Column(Modifier.fillMaxWidth().padding(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(p.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                MusicaStore.smartOptions?.let { o ->
                    Text("${if (p.match == "any") "Cualquiera de estas" else "Todas estas"}: ${p.rules.joinToString(" · ") { o.text(it) }}. Se actualiza sola.",
                        style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                }
                if (songs.isNotEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TvButton("Reproducir", Icons.Filled.PlayArrow, primary = false, modifier = Modifier.weight(1f)) { nav.play(songs, 0, false) }
                    TvButton("Aleatorio", Icons.Filled.Shuffle, primary = false, modifier = Modifier.weight(1f)) { nav.play(songs.shuffled(), 0, false) }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TvButton("Cambiar reglas", Icons.Filled.Tune, primary = false, modifier = Modifier.weight(1f)) { editing = true }
                    TvButton("Borrar", Icons.Filled.Delete, primary = false, modifier = Modifier.weight(1f)) { askDelete = true }
                }
                PinButton(api, MusicPin("inteligente", p.id, p.name), Modifier.fillMaxWidth())
                if (songs.isEmpty()) Text("Ninguna canción cumple las reglas por ahora.", color = CR.Texto2)
            }
        }
        itemsIndexed(songs, key = { _, it -> it.id }) { i, t -> SongRow(t, api, leadingArt = true, number = null, nav = nav) { nav.play(songs, i, false) } }
    }
    if (editing) SmartEditorDialog(api, p, onSaved = { reload++ }) { editing = false }
    if (askDelete) AlertDialog(
        onDismissRequest = { askDelete = false }, containerColor = CR.AzulPanel, shape = RoundedCornerShape(8.dp),
        title = { Text("¿Borrar esta playlist inteligente?") },
        confirmButton = { TvButton("Borrar", Icons.Filled.Delete) { askDelete = false; scope.launch { runCatching { api.deleteSmart(id) }; MusicaStore.loadSmart(api); onClose() } } },
        dismissButton = { TvButton("Cancelar", null, primary = false) { askDelete = false } },
    )
}

/** Crear o cambiar una playlist inteligente: nombre, reglas, orden y máximo, con cuántas canciones saldrían. */
@Composable
private fun SmartEditorDialog(api: Api, original: SmartPlaylist?, onSaved: (SmartPlaylist) -> Unit, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { if (MusicaStore.smartOptions == null) MusicaStore.loadSmart(api) }
    val opts = MusicaStore.smartOptions
    var name by remember { mutableStateOf(original?.name ?: "") }
    var match by remember { mutableStateOf(original?.match ?: "all") }
    var sort by remember { mutableStateOf(original?.sort ?: "azar") }
    var limit by remember { mutableIntStateOf(original?.limit ?: 100) }
    // Cada regla: campo, operación y lo escrito (uno o dos textos).
    val fields = remember { mutableStateListOf<String>().apply { addAll(original?.rules?.map { it.field } ?: listOf("genero")) } }
    val ops = remember { mutableStateListOf<String>().apply { addAll(original?.rules?.map { it.op } ?: listOf("es")) } }
    val texts = remember {
        mutableStateListOf<List<String>>().apply {
            addAll(original?.rules?.map { r ->
                when (val v = r.value) { null -> emptyList(); is List<*> -> v.map { (it as? Double)?.toLong()?.toString() ?: "" }; else -> listOf(r.valueLabel) }
            } ?: listOf(listOf("")))
        }
    }
    var preview by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }

    fun built(): SmartPlaylist? {
        val o = opts ?: return null
        val rules = fields.indices.map { i ->
            val r = SmartRule(fields[i], ops[i], null)
            val t = texts.getOrNull(i).orEmpty()
            val v: Any? = when (o.inputOf(r)) {
                "nada" -> null
                "rango" -> listOf(t.getOrNull(0)?.toDoubleOrNull() ?: 0.0, t.getOrNull(1)?.toDoubleOrNull() ?: 0.0)
                "numero" -> t.firstOrNull()?.toDoubleOrNull()
                else -> t.firstOrNull() ?: ""
            }
            r.copy(value = v)
        }
        return SmartPlaylist(original?.id ?: "", name.ifBlank { "prueba" }, match, rules, sort, limit)
    }
    // Cuántas canciones saldrían (solo con las reglas completas, para no pedir de más).
    val sig = listOf(match, sort, limit, fields.toList(), ops.toList(), texts.toList()).toString()
    LaunchedEffect(sig, opts) {
        delay(400)
        val p = built() ?: return@LaunchedEffect
        val complete = p.rules.all { r -> when (val v = r.value) { null -> opts?.inputOf(r) == "nada"; is String -> v.isNotBlank(); else -> true } }
        preview = if (!complete) "Escriba el dato de cada regla para ver cuántas canciones salen."
        else runCatching { api.trySmart(p) }.fold({ "Ahora tendría ${plural(it, "canción", "canciones")}." }, { "Escriba el dato de cada regla para ver cuántas canciones salen." })
    }

    AlertDialog(
        onDismissRequest = onClose, containerColor = CR.AzulPanel, shape = RoundedCornerShape(8.dp),
        title = { Text(if (original == null) "Playlist inteligente nueva" else "Cambiar reglas") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(name, { name = it }, placeholder = { Text("Nombre (ej.: Rock de los 80 sin escuchar)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Text("Canciones que cumplan", fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Choice("todas las reglas", match == "all") { match = "all" }
                    Choice("cualquiera", match == "any") { match = "any" }
                }
                if (opts == null) CircularProgressIndicator(color = CR.Dorado)
                else fields.indices.forEach { i ->
                    val field = opts.fields.firstOrNull { it.id == fields[i] }
                    Column(Modifier.fillMaxWidth().background(CR.AzulNoche, RoundedCornerShape(6.dp)).padding(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Picker(field?.label ?: fields[i], opts.fields.map { it.id to it.label }, Modifier.weight(1f)) { v ->
                                fields[i] = v
                                ops[i] = opts.fields.firstOrNull { it.id == v }?.ops?.firstOrNull()?.id ?: "es"
                                texts[i] = listOf("")
                            }
                            Spacer(Modifier.width(6.dp))
                            Picker(field?.ops?.firstOrNull { it.id == ops[i] }?.label ?: ops[i], field?.ops?.map { it.id to it.label }.orEmpty(), Modifier.weight(1f)) { v -> ops[i] = v }
                            if (fields.size > 1) IconButton({ fields.removeAt(i); ops.removeAt(i); texts.removeAt(i) }) { Icon(Icons.Filled.Close, "Quitar regla", tint = CR.Texto2) }
                        }
                        when (opts.inputOf(SmartRule(fields[i], ops[i], null))) {
                            "nada" -> {}
                            "rango" -> Row(verticalAlignment = Alignment.CenterVertically) {
                                val t = texts[i]
                                OutlinedTextField(t.getOrElse(0) { "" }, { v -> texts[i] = listOf(v, t.getOrElse(1) { "" }) }, placeholder = { Text("desde") },
                                    singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.weight(1f))
                                Text(" y ")
                                OutlinedTextField(t.getOrElse(1) { "" }, { v -> texts[i] = listOf(t.getOrElse(0) { "" }, v) }, placeholder = { Text("hasta") },
                                    singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.weight(1f))
                            }
                            else -> {
                                val num = opts.inputOf(SmartRule(fields[i], ops[i], null)) == "numero"
                                OutlinedTextField(texts[i].getOrElse(0) { "" }, { v -> texts[i] = listOf(v) },
                                    placeholder = { Text(when (fields[i]) { "tono" -> "Ej.: Am"; "genero" -> "Ej.: Rock"; else -> if (num) "Número" else "" }) },
                                    singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = if (num) KeyboardType.Number else KeyboardType.Text), modifier = Modifier.fillMaxWidth())
                            }
                        }
                    }
                }
                TvButton("Otra regla", Icons.Filled.Add, primary = false) { fields.add("genero"); ops.add("es"); texts.add(listOf("")) }
                if (opts != null) {
                    Text("Orden", fontWeight = FontWeight.Bold)
                    Picker(opts.sorts.firstOrNull { it.first == sort }?.second ?: sort, opts.sorts, Modifier.fillMaxWidth()) { sort = it }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Máximo $limit canciones", Modifier.weight(1f))
                    IconButton({ limit = (limit - 10).coerceAtLeast(10) }) { Icon(Icons.Filled.Remove, "Menos") }
                    IconButton({ limit = (limit + 10).coerceAtMost(500) }) { Icon(Icons.Filled.Add, "Más") }
                }
                if (preview.isNotEmpty()) Text(preview, color = CR.Texto2)
                error?.let { Text(it, color = CR.Rojo) }
            }
        },
        confirmButton = {
            TvButton("Guardar", null) {
                val p = built() ?: return@TvButton
                scope.launch {
                    runCatching { api.saveSmart(p.copy(name = name.trim().ifEmpty { "Playlist inteligente" }), original == null) }
                        .onSuccess { MusicaStore.loadSmart(api); onSaved(it); onClose() }
                        .onFailure { error = it.message }
                }
            }
        },
        dismissButton = { TvButton("Cancelar", null, primary = false) { onClose() } },
    )
}

/** Opción elegible (rectangular, con el acento cuando está elegida). */
@Composable
private fun Choice(label: String, on: Boolean, onClick: () -> Unit) {
    Text(label, color = if (on) CR.OnAcento else CR.Blanco, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
        modifier = Modifier.tvFocusable(RoundedCornerShape(6.dp), onClick = onClick)
            .background(if (on) CR.Rojo else CR.AzulNoche, RoundedCornerShape(6.dp)).padding(horizontal = 12.dp, vertical = 8.dp))
}

/** Un menú desplegable sencillo: muestra lo elegido y al tocarlo deja escoger. */
@Composable
internal fun Picker(current: String, options: List<Pair<String, String>>, modifier: Modifier = Modifier, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp)) { open = true }.background(CR.AzulPanel, RoundedCornerShape(6.dp))
            .padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(current, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(Icons.Filled.ArrowDropDown, null, tint = CR.Texto2)
        }
        DropdownMenu(open, { open = false }) {
            options.forEach { (k, label) -> DropdownMenuItem({ Text(label) }, { open = false; onPick(k) }) }
        }
    }
}

@Composable
fun FolderScreen(id: String, library: Library, api: Api, nav: Nav, onSection: (String?) -> Unit) {
    val scope = rememberCoroutineScope()
    var askName by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { if (MusicaStore.folders.isEmpty()) MusicaStore.loadFolders(api) }
    val f = MusicaStore.folders.firstOrNull { it.id == id }
    val list = f?.playlists.orEmpty().mapNotNull { MyMusic.find(it) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            Row(Modifier.fillMaxWidth().padding(8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                TvButton("Cambiar nombre", Icons.Filled.Edit, primary = false, modifier = Modifier.weight(1f)) { askName = true }
                TvButton("Borrar carpeta", Icons.Filled.Delete, primary = false, modifier = Modifier.weight(1f)) {
                    scope.launch { runCatching { api.deleteFolder(id) }.onSuccess { MusicaStore.folders = it }; onSection("playlists") }
                }
            }
        }
        item { Text("Al borrar la carpeta, las playlists quedan sueltas.", style = MaterialTheme.typography.bodySmall, color = CR.Texto2, modifier = Modifier.padding(horizontal = 8.dp)) }
        if (list.isEmpty()) item { Text("Vacía. Abra una playlist y toque «Mover a carpeta».", color = CR.Texto2, modifier = Modifier.padding(8.dp)) }
        list.forEach { p ->
            item(key = p.id) {
                Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { nav.openPlaylist(p.id) }.padding(horizontal = 8.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    PlaylistCover(p, library, api, 60.dp)
                    Spacer(Modifier.width(14.dp))
                    Text(p.name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2)
                }
            }
        }
    }
    if (askName) PlaylistNameDialog("Cambiar nombre", f?.name ?: "", "Guardar", onDone = { name ->
        askName = false
        if (name.isNotBlank()) scope.launch { runCatching { api.changeFolder(id, name = name.trim()) }.onSuccess { MusicaStore.folders = it } }
    }, onCancel = { askName = false })
}

/** En una playlist propia: moverla a una carpeta y fijarla arriba. */
@Composable
fun PlaylistMusicaButtons(api: Api, playlist: Playlist) {
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var askName by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { if (MusicaStore.folders.isEmpty()) MusicaStore.loadFolders(api) }
    val cur = MusicaStore.folderOf(playlist.id)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.weight(1f)) {
            TvButton(cur?.let { "Carpeta: ${it.name}" } ?: "Mover a carpeta", Icons.Filled.Folder, primary = false, modifier = Modifier.fillMaxWidth()) { open = true }
            DropdownMenu(open, { open = false }) {
                MusicaStore.folders.forEach { f ->
                    DropdownMenuItem({ Text((if (cur?.id == f.id) "✓ " else "") + f.name) }, { open = false; scope.launch { MusicaStore.move(api, playlist.id, f) } })
                }
                if (cur != null) DropdownMenuItem({ Text("Sin carpeta") }, { open = false; scope.launch { MusicaStore.move(api, playlist.id, null) } })
                DropdownMenuItem({ Text("Carpeta nueva…") }, { open = false; askName = true })
            }
        }
        PinButton(api, MusicPin("playlist", playlist.id, playlist.name), Modifier.weight(1f))
    }
    if (askName) PlaylistNameDialog("Carpeta nueva", "", "Crear", onDone = { name ->
        askName = false
        if (name.isNotBlank()) scope.launch { MusicaStore.createFolder(api, name.trim(), playlist.id) }
    }, onCancel = { askName = false })
}

// ---------- Fiesta y karaoke (el celular pide canciones, manda emojis y sirve de micrófono) ----------

@Composable
fun FiestaScreen(library: Library, api: Api) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf<FiestaList?>(null) }
    var state by remember { mutableStateOf<FiestaState?>(null) }
    var code by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var query by remember { mutableStateOf("") }
    var message by remember { mutableStateOf<String?>(null) }
    val myName = remember { Prefs(ctx).userName }
    val micPermission = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { ok ->
        val s = state
        if (ok && s != null) { FiestaMic.start(ctx, s.code) } else if (!ok) { FiestaMic.error = "Dele permiso al micrófono a TicoVibes." }
    }
    LaunchedEffect(Unit) {
        list = runCatching { api.fiestas() }.getOrNull()
        if (state == null) list?.mine?.takeIf { !it.ended }?.let { state = it }
    }
    // Espera cambios de la fiesta (otra canción, la fila, quién canta) mientras esta pantalla está abierta.
    val code0 = state?.takeIf { !it.ended }?.code
    LaunchedEffect(code0) {
        while (code0 != null) {
            val s = state ?: break
            val v = runCatching { api.fiestaWait(s.code, s.version) }.getOrNull()
            if (v == null) { delay(3000); continue }
            state = v
            if (v.ended) { FiestaMic.stop(ctx); break }
        }
    }
    DisposableEffect(Unit) { onDispose { FiestaMic.stop(ctx) } }
    // Cantando no se apaga la pantalla (al apagarse, Android le quita el micrófono a la app).
    val view = androidx.compose.ui.platform.LocalView.current
    DisposableEffect(FiestaMic.on) { view.keepScreenOn = FiestaMic.on; onDispose { view.keepScreenOn = false } }
    fun join(c: String) = scope.launch {
        runCatching { api.fiestaJoin(c) }.onSuccess { state = it; error = null }.onFailure { error = it.message }
    }

    val found = rememberSongHits(api, library, query, 15)
    val s = state
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(8.dp, 8.dp, 8.dp, 110.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (s != null && !s.ended) {
            item { ResolveIds(api, library, remember(s.queue, s.current) { (listOfNotNull(s.current) + s.queue).distinct() })
                Text("La fiesta de ${s.hostName ?: ""}", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold) }
            item {
                val cur = s.current?.let { library.byId(it) }
                Text(if (s.current == null) "Esperando la primera canción…" else "Suena: ${cur?.title ?: "Canción"}${cur?.let { " — ${it.artistName()}" } ?: ""}")
            }
            s.singer?.let { item { Text("🎤 Está cantando: $it", color = CR.Rojo) } }
            item {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    s.emojis.forEach { e ->
                        Box(Modifier.weight(1f).tvFocusable(RoundedCornerShape(6.dp)) { scope.launch { runCatching { api.fiestaReact(s.code, e) } } }
                            .background(CR.AzulPanel, RoundedCornerShape(6.dp)).padding(vertical = 6.dp), Alignment.Center) { Text(e, fontSize = 24.sp) }
                    }
                }
            }
            item {
                TvButton(if (FiestaMic.on) "Dejar de cantar" else "Cantar con este celular", if (FiestaMic.on) Icons.Filled.Stop else Icons.Filled.Mic,
                    primary = !FiestaMic.on, modifier = Modifier.fillMaxWidth()) {
                    if (FiestaMic.on) FiestaMic.stop(ctx)
                    else if (FiestaMic.hasPermission(ctx)) FiestaMic.start(ctx, s.code)
                    else micPermission.launch(android.Manifest.permission.RECORD_AUDIO)
                }
            }
            item { SingPanel() }
            FiestaMic.error?.let { e -> item { Text(e, style = MaterialTheme.typography.bodySmall, color = CR.Rojo) } }
            item { SectionTitle("Pedir canciones") }
            item {
                OutlinedTextField(query, { query = it }, placeholder = { Text("Buscar una canción") }, singleLine = true,
                    keyboardActions = closeKeyboard(), leadingIcon = { Icon(Icons.Filled.Search, null) }, modifier = Modifier.fillMaxWidth())
            }
            if (query.trim().length >= 2) {
                val q = query.trim().lowercase()
                val hits = if (library.catalogOnly) found else library.music.filter { it.title.lowercase().contains(q) || it.artistName().lowercase().contains(q) }.take(15)
                hits.forEach { it0 ->
                    item(key = "h" + it0.id) {
                        Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) {
                            scope.launch {
                                runCatching { api.fiestaAdd(s.code, it0.id) }.onSuccess { state = it; message = "«${it0.title}» va en la fila." }.onFailure { message = it.message }
                            }
                        }.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(it0.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(it0.artistName(), style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
                            }
                            Text("Pedir", color = CR.Rojo, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
            message?.let { m -> item { Text(m, style = MaterialTheme.typography.bodySmall, color = CR.Texto2) } }
            item { SectionTitle("Lo que sigue") }
            val from = s.index + 1
            if (from >= s.queue.size) item { Text("No hay más canciones en la fila. ¡Pidan una!", color = CR.Texto2) }
            s.queue.forEachIndexed { i, id ->
                if (i >= from) item(key = "q$i:$id") {
                    val it0 = library.byId(id)
                    val by = s.addedBy[i.toString()]
                    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(it0?.title ?: "Canción", maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${it0?.artistName() ?: ""} · pidió ${by ?: "?"}", style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
                        }
                        if (by == myName) IconButton({ scope.launch { runCatching { api.fiestaRemove(s.code, i) }.onSuccess { state = it } } }) {
                            Icon(Icons.Filled.Close, "Quitar", tint = CR.Texto2)
                        }
                    }
                }
            }
            // Con la misma cuenta de la tele no sale: salir terminaría la fiesta para todos.
            if (!s.isHost) item {
                TvButton("Salir de la fiesta", Icons.AutoMirrored.Filled.ExitToApp, primary = false, modifier = Modifier.fillMaxWidth()) {
                    FiestaMic.stop(ctx)
                    scope.launch { api.fiestaLeave(s.code); state = null; list = runCatching { api.fiestas() }.getOrNull() }
                }
            }
        } else {
            item {
                Text("En el Fire TV abra Música → «Fiesta y karaoke» (o la página web de TicoVibes en la tele o la compu): sale un código QR. Sus amigos lo escanean y piden canciones sin cuenta; con esta app, el celular sirve de micrófono.",
                    style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            }
            if (s?.ended == true) item { Text("La fiesta terminó. ¡Gracias por venir!") }
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(code, { code = it.filter(Char::isDigit).take(4) }, placeholder = { Text("Código de 4 números") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.weight(1f))
                    Spacer(Modifier.width(8.dp))
                    TvButton("Entrar", null) { if (code.length == 4) join(code) }
                }
            }
            list?.open.orEmpty().forEach { f ->
                item(key = "f" + f.code) { TvButton("Entrar a la fiesta de ${f.hostName}", Icons.Filled.Celebration, primary = false, modifier = Modifier.fillMaxWidth()) { join(f.code) } }
            }
            error?.let { e -> item { Text(e, color = CR.Rojo) } }
        }
    }
}

/** Cómo va la voz: por dónde viaja, cuánto tarda en salir por el parlante y la guía de los audífonos. Igual que en el iPhone. */
@Composable
private fun SingPanel() {
    val ctx = LocalContext.current
    val m = FiestaMic
    @Composable fun note(t: String, color: androidx.compose.ui.graphics.Color = CR.Texto2) = Text(t, style = MaterialTheme.typography.bodySmall, color = color)
    if (!m.on) { note("La voz sale por la tele, junto con la música sin voz. Con audífonos en este celular se canta a tiempo aunque el parlante sea Bluetooth."); return }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        when (m.link) {
            FiestaMic.Link.Conectando -> note("Buscando la tele en el Wi-Fi…")
            FiestaMic.Link.Servidor -> note("La voz va por el servidor y sale con retraso. Para cantar directo: la fiesta abierta en la app del Fire TV y este celular en el mismo Wi-Fi.", CR.Rojo)
            FiestaMic.Link.Directo -> {
                val ms = if (m.lagMs >= 0) "${m.lagMs} ms" else "…"
                Text(if (m.measured) "Directo a la tele · la voz sale por el parlante $ms después" else "Directo a la tele · retraso sin medir (más o menos $ms)", fontWeight = FontWeight.Bold)
                when {
                    m.measuring -> note("Midiendo: van a sonar unos tonos. Tenga el celular cerca del parlante, sin hablar.")
                    m.headphones && m.guideOn -> note("Cante con la música de los audífonos, no con la del parlante: va adelantada para que su voz salga a tiempo.")
                    m.headphones -> note("La guía está apagada: su voz sale por el parlante después de la música.")
                    else -> note("Póngase audífonos en este celular para cantar a tiempo. Sin ellos, su voz sale por el parlante un poco después.")
                }
                if (m.measureFailed && !m.measuring) note("No se pudo medir. Suba el volumen del parlante, acerque el celular y pruebe otra vez.", CR.Rojo)
                if (!m.measuring) TvButton(if (m.measured) "Medir otra vez el retraso" else "Medir el retraso del parlante", Icons.Filled.GraphicEq, primary = !m.measured,
                    modifier = Modifier.fillMaxWidth()) { m.measure() }
                if (m.headphones) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("Guía en los audífonos", Modifier.weight(1f))
                        Switch(m.guideOn, { m.setGuide(ctx, it) })
                    }
                    if (m.guideOn) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text("Ajuste fino: ${if (m.fine > 0) "+" else ""}${m.fine} ms")
                            note("Si su voz sale tarde, toque +. Si sale antes, toque −.")
                        }
                        IconButton({ m.setFine(ctx, m.fine - 10) }) { Icon(Icons.Filled.Remove, "Menos") }
                        IconButton({ m.setFine(ctx, m.fine + 10) }) { Icon(Icons.Filled.Add, "Más") }
                    }
                }
            }
        }
    }
}

// ---------- Letra traducida y pronunciación ----------

/** Aviso chiquito sobre la letra («Traducida al español.»). Los botones están en el menú de los tres puntitos. */
@Composable
fun LyricsExtrasNote(api: Api, songId: String) {
    LaunchedEffect(songId) {
        // Cambió la canción con la traducción o la pronunciación prendida: se pide la de esta.
        LyricsExtras.mode?.let { m -> LyricsExtras.mode = null; LyricsExtras.toggle(api, m, songId) }
    }
    Column(Modifier.fillMaxWidth().padding(top = 6.dp)) {
        if (LyricsExtras.busy) CircularProgressIndicator(Modifier.size(18.dp), color = CR.Blanco, strokeWidth = 2.dp)
        else LyricsExtras.note?.let { Text(it, fontSize = 12.sp, color = CR.Blanco.copy(alpha = 0.6f), modifier = Modifier.padding(top = 4.dp)) }
    }
}

/** Para que «Atrás» del celular cierre una vista de adentro (semana, mes, un día como hoy) dentro del resumen. */
@Composable
fun ResumenSub(sub: String, library: Library?, api: Api, nav: Nav, onBack: () -> Unit) {
    BackHandler { onBack() }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            TvButton("Volver al resumen", Icons.AutoMirrored.Filled.ArrowBack, primary = false) { onBack() }
        }
        when (sub) {
            "semana" -> PeriodScreen("semana", library, api, nav)
            "mes" -> PeriodScreen("mes", library, api, nav)
            else -> OnThisDayScreen(library, api, nav)
        }
    }
}
