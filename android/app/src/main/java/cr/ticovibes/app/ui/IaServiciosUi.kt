package cr.ticovibes.app.ui

import cr.ticovibes.app.data.resolve
import cr.ticovibes.app.data.songs
import android.widget.VideoView
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import coil.request.ImageRequest
import cr.ticovibes.app.IaExtras
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.Route
import cr.ticovibes.app.data.Show
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Pantallas de los extras con IA: «¿Qué ha pasado?» en la serie, el locutor en el perfil, el asistente para
 * conversar y las fotos familiares. Igual que el iPhone (IaServiciosViews.swift).
 */

// ---------- ¿Qué ha pasado? ----------

@Composable
fun IaResumenDialog(api: Api, id: String, titulo: String, onClose: () -> Unit) {
    var texto by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(id) {
        runCatching { api.iaResumen(id, null) }
            .onSuccess { r -> texto = r.texto + "\n\nSin adelantar nada: solo con lo que has visto" + (r.hasta?.let { " (hasta $it)" } ?: "") + "." }
            .onFailure { error = it.message ?: "No se pudo hacer el resumen." }
    }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("¿Qué ha pasado?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(titulo, color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(8.dp))
                when {
                    texto != null -> Text(texto!!)
                    error != null -> Text(error!!, color = CR.Dorado)
                    else -> Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(20.dp), color = CR.Rojo, strokeWidth = 2.dp)
                        Spacer(Modifier.width(10.dp))
                        Text("Pensando… (en el mini PC puede tardar un minuto)", color = CR.Texto2)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text("Listo") } },
    )
}

/** Botón en la ficha de una serie que ya empezó a ver. */
@Composable
fun IaResumenButton(show: Show, api: Api, prefs: Prefs) {
    if (Route.away || !IaExtras.f.resumen) return
    val visto = show.episodes.any { prefs.isWatched(it.id) || prefs.position(it.id) > 60_000 }
    if (!visto) return
    var open by remember { mutableStateOf(false) }
    Spacer(Modifier.height(10.dp))
    TvButton("¿Qué ha pasado?", Icons.Filled.Forum, primary = false) { open = true }
    if (open) IaResumenDialog(api, show.id, show.name) { open = false }
}

// ---------- Locutor (perfil) ----------

@Composable
fun LocutorSettings(api: Api) {
    val scope = rememberCoroutineScope()
    var msg by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader) { IaExtras.refresh(api) }
    val f = IaExtras.f
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Que un locutor presente las canciones", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            Switch(f.locutor && f.locutorActivo, { on ->
                scope.launch { runCatching { IaExtras.setLocutor(api, on) }.onFailure { msg = it.message } }
            }, enabled = f.locutor, colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
        }
        Text(if (f.locutor) "Dice el artista, un dato curioso y la hora, como en la radio. Se prepara antes, mientras suena la canción anterior."
             else "Todavía no está disponible: el administrador tiene que configurar el proveedor de IA y la voz en la web (⚙ Bibliotecas → Extras con IA).",
            style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        msg?.let { Text(it, color = CR.Dorado) }
    }
}

// ---------- Asistente ----------

/** Lo que pide el asistente: poner música o abrir una película o serie. */
private suspend fun abrir(id: String, clase: String?, api: Api, library: Library?, nav: Nav) {
    val lib = library ?: return
    api.resolve(lib, listOf(id))
    if (clase == "serie" || lib.show(id) != null) { if (lib.show(id) != null) nav.openSeries(id); return }
    val it = lib.byId(id) ?: return
    if (it.isAudio) nav.play(listOf(it), 0, false) else if (it.isEpisode) it.seriesKey?.let(nav::openSeries) else nav.openMovie(it)
}

@Composable
fun AsistenteScreen(api: Api, library: Library?, nav: Nav, onBack: () -> Unit) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    val mensajes = remember { mutableStateListOf<Api.IaMensaje>() }
    var fichas by remember { mutableStateOf<List<Api.IaFicha>>(emptyList()) }
    var texto by remember { mutableStateOf("") }
    var pensando by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val list = rememberLazyListState()
    LaunchedEffect(mensajes.size, fichas) { if (mensajes.isNotEmpty()) list.animateScrollToItem(list.layoutInfo.totalItemsCount.coerceAtLeast(1) - 1) }
    val enviar = {
        val t = texto.trim()
        if (t.isNotEmpty() && !pensando) {
            texto = ""; error = null
            mensajes += Api.IaMensaje("user", t)
            pensando = true
            scope.launch {
                runCatching { api.iaAsistente(mensajes.toList()) }
                    .onSuccess { r ->
                        mensajes += Api.IaMensaje("assistant", r.respuesta)
                        fichas = r.fichas
                        r.acciones.forEach { a ->
                            if (a.tipo == "musica") {
                                val songs = runCatching { api.songs(library, a.ids) }.getOrNull().orEmpty()
                                if (songs.isNotEmpty()) nav.play(songs, 0, false)
                            } else if (a.tipo == "abrir" && a.id != null) runCatching { abrir(a.id, a.clase, api, library, nav) }
                        }
                    }
                    .onFailure { mensajes.removeAt(mensajes.lastIndex); error = it.message ?: "No se pudo." }
                pensando = false
            }
        }
    }
    Column(Modifier.fillMaxSize().padding(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.tvFocusable(RoundedCornerShape(20.dp), onClick = onBack).padding(6.dp)) { Icon(Icons.Filled.ArrowBack, "Atrás") }
            Spacer(Modifier.width(6.dp))
            Text("Asistente", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Black, modifier = Modifier.weight(1f))
            TvButton("Empezar de nuevo", null, primary = false) { mensajes.clear(); fichas = emptyList(); error = null }
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, verticalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(vertical = 10.dp)) {
            if (mensajes.isEmpty()) item {
                Text(if (Route.away) "Puedo buscar y poner música. Por ejemplo: «pon algo como Coldplay»."
                     else "Puedo buscar en la biblioteca, recomendar, poner música y abrir películas o series. Por ejemplo: «¿qué vemos esta noche?» o «pon algo como Coldplay».",
                    color = CR.Texto2)
            }
            items(mensajes) { m ->
                val yo = m.role == "user"
                Box(Modifier.fillMaxWidth(), contentAlignment = if (yo) Alignment.CenterEnd else Alignment.CenterStart) {
                    Text(m.content, color = if (yo) CR.OnAcento else CR.Blanco,
                        modifier = Modifier.widthIn(max = 520.dp).clip(RoundedCornerShape(6.dp)).background(if (yo) CR.Rojo else CR.AzulPanel)
                            .padding(horizontal = 12.dp, vertical = 8.dp))
                }
            }
            items(fichas) { f ->
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(4.dp)).background(CR.AzulPanel)
                    .tvFocusable(RoundedCornerShape(4.dp)) { scope.launchOrSay(ctx) { abrir(f.id, f.tipo, api, library, nav) } }.padding(6.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Poster(f.titulo, "${api.baseUrl}/art/${f.id}", api, Modifier.size(40.dp, 60.dp).clip(RoundedCornerShape(3.dp)))
                    Spacer(Modifier.width(10.dp))
                    Column {
                        Text(f.titulo, fontWeight = FontWeight.Bold)
                        Text(listOfNotNull(mapOf("pelicula" to "Película", "serie" to "Serie", "cancion" to "Canción")[f.tipo], f.sub).joinToString(" · "),
                            color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
            if (pensando) item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(18.dp), color = CR.Rojo, strokeWidth = 2.dp)
                    Spacer(Modifier.width(8.dp)); Text("Pensando…", color = CR.Texto2)
                }
            }
            error?.let { e -> item { Text(e, color = CR.Dorado) } }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(texto, { texto = it.take(500) }, placeholder = { Text("Escriba aquí…") }, singleLine = true,
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Send),
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSend = { enviar() }),
                modifier = Modifier.weight(1f).tvTypeOnClick())
            Spacer(Modifier.width(8.dp))
            TvButton("Enviar", Icons.Filled.Send) { enviar() }
        }
    }
}

// ---------- Fotos familiares ----------

private enum class FotosVista(val label: String) { Tiempo("Línea de tiempo"), Albumes("Álbumes"), Dia("Un día como hoy"), Personas("Personas") }
private sealed interface FotosFuente {
    data class Todas(val q: String) : FotosFuente
    data class Album(val id: String) : FotosFuente
    data class Persona(val id: String) : FotosFuente
}

@Composable
fun FotosScreen(api: Api, onBack: () -> Unit) {
    var vista by rememberSaveable { mutableStateOf(FotosVista.Tiempo) }
    var estado by remember { mutableStateOf<Api.FotosEstado?>(null) }
    var q by rememberSaveable { mutableStateOf("") }
    var buscado by rememberSaveable { mutableStateOf("") }
    // Álbum o persona abiertos (título y fuente).
    var abierto by remember { mutableStateOf<Pair<String, FotosFuente>?>(null) }
    LaunchedEffect(api.baseUrl) { estado = runCatching { api.fotosEstado() }.getOrNull() }
    BackHandler(enabled = abierto != null) { abierto = null }

    Column(Modifier.fillMaxSize().padding(horizontal = 10.dp)) {
        Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.tvFocusable(RoundedCornerShape(20.dp)) { if (abierto != null) abierto = null else onBack() }.padding(6.dp)) { Icon(Icons.Filled.ArrowBack, "Atrás") }
            Spacer(Modifier.width(6.dp))
            Text(abierto?.first ?: "Fotos", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Black)
        }
        val e = estado
        when {
            e == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Rojo) }
            !e.hay -> Text("Todavía no hay fotos. En la web, ⚙ Bibliotecas, el administrador agrega una biblioteca de tipo «Fotos familiares» con la carpeta de las fotos y videos de la casa.",
                color = CR.Texto2, modifier = Modifier.padding(12.dp))
            abierto != null -> FotosTimeline(api, abierto!!.second, header = {})
            else -> {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 4.dp)) {
                    FotosVista.entries.filter { it != FotosVista.Personas || e.ia }.forEach { v -> UnderlineTab(v.label, v == vista) { vista = v } }
                }
                Text("${e.fotos} fotos y ${e.videos} videos.", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                when (vista) {
                    FotosVista.Tiempo -> {
                        OutlinedTextField(q, { q = it; if (it.isBlank()) buscado = "" },
                            placeholder = { Text(if (e.ia) "Buscar: playa, cumpleaños, perro, 2019…" else "Buscar por carpeta, mes o año…") }, singleLine = true,
                            leadingIcon = { Icon(Icons.Filled.Search, null) },
                            keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Search),
                            keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSearch = { buscado = q.trim() }),
                            modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp).tvTypeOnClick())
                        key(buscado) {
                            FotosTimeline(api, FotosFuente.Todas(buscado), header = { if (buscado.isEmpty()) FotosDia(api, corto = true) })
                        }
                    }
                    FotosVista.Albumes -> FotoAlbumes(api) { a -> abierto = a.nombre to FotosFuente.Album(a.id) }
                    FotosVista.Dia -> Column(Modifier.verticalScroll(rememberScrollState())) { FotosDia(api, corto = false) }
                    FotosVista.Personas -> FotoPersonas(api) { p -> abierto = (p.nombre.ifBlank { "Sin nombre" }) to FotosFuente.Persona(p.id) }
                }
            }
        }
    }
}

private val mesFmt = SimpleDateFormat("MMMM 'de' yyyy", Locale("es", "CR"))

@Composable
private fun FotosTimeline(api: Api, fuente: FotosFuente, header: @Composable () -> Unit) {
    val scope = rememberCoroutineScope()
    val fotos = remember(fuente) { mutableStateListOf<Api.Foto>() }
    var mas by remember(fuente) { mutableStateOf(false) }
    var modo by remember(fuente) { mutableStateOf("fecha") }
    var cargando by remember(fuente) { mutableStateOf(false) }
    var abierta by remember { mutableStateOf<Int?>(null) }
    val cargar: (Long?) -> Unit = { antes ->
        cargando = true
        scope.launch {
            runCatching {
                when (fuente) {
                    is FotosFuente.Todas -> api.fotos(q = fuente.q, antes = antes)
                    is FotosFuente.Album -> api.fotos(album = fuente.id, antes = antes)
                    is FotosFuente.Persona -> api.fotos(persona = fuente.id, antes = antes)
                }
            }.onSuccess { r -> fotos += r.fotos; mas = r.mas; modo = r.modo }
            cargando = false
        }
    }
    LaunchedEffect(fuente) { if (fotos.isEmpty()) cargar(null) }
    val grupos = remember(fotos.size, modo) {
        if (modo == "ia") listOf("" to fotos.toList())
        else fotos.groupBy { mesFmt.format(Date(it.fecha)).replaceFirstChar { c -> c.uppercase() } }.toList()
    }
    LazyVerticalGrid(GridCells.Adaptive(96.dp), Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp), contentPadding = PaddingValues(bottom = 96.dp)) {
        item(span = { GridItemSpan(maxLineSpan) }) { Column { header() } }
        if (modo == "ia") item(span = { GridItemSpan(maxLineSpan) }) {
            Text("Búsqueda con IA: las fotos que más se parecen a lo que escribió.", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
        }
        if (fotos.isEmpty() && !cargando) item(span = { GridItemSpan(maxLineSpan) }) { Text("No hay fotos aquí.", color = CR.Texto2) }
        grupos.forEach { (titulo, lista) ->
            if (titulo.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
                Text(titulo, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 10.dp, bottom = 4.dp))
            }
            items(lista, key = { it.id }) { f -> FotoMini(api, f) { abierta = fotos.indexOf(f) } }
        }
        if (mas && modo != "ia") item(span = { GridItemSpan(maxLineSpan) }) {
            Box(Modifier.padding(top = 10.dp)) { TvButton(if (cargando) "Cargando…" else "Ver más", null, primary = false) { if (!cargando) cargar(fotos.lastOrNull()?.fecha) } }
        }
    }
    abierta?.let { i -> FotoVisor(api, fotos.toList(), i) { abierta = null } }
}

@Composable
private fun FotoMini(api: Api, f: Api.Foto, onClick: () -> Unit) {
    val ctx = LocalContext.current
    Box(Modifier.aspectRatio(1f).clip(RoundedCornerShape(3.dp)).background(CR.AzulPanel).tvFocusable(RoundedCornerShape(3.dp), onClick = onClick)) {
        AsyncImage(remember(f.id) { ImageRequest.Builder(ctx).data(api.fotoUrl(f.id, mini = true)).crossfade(true).build() },
            contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        if (f.isVideo) Text("▶ ${f.duracion?.let { cr.ticovibes.app.iaTiempo(it) } ?: ""}", color = Color.White, style = MaterialTheme.typography.labelSmall,
            modifier = Modifier.align(Alignment.BottomEnd).padding(3.dp).background(Color(0xB3000000), RoundedCornerShape(3.dp)).padding(horizontal = 4.dp))
    }
}

@Composable
private fun FotosDia(api: Api, corto: Boolean) {
    var grupos by remember { mutableStateOf<List<Api.FotoGrupo>?>(null) }
    var abierta by remember { mutableStateOf<Pair<List<Api.Foto>, Int>?>(null) }
    LaunchedEffect(api.baseUrl) { grupos = runCatching { api.fotosDia() }.getOrDefault(emptyList()) }
    val g = grupos ?: return
    if (g.isEmpty()) { if (!corto) Text("No hay fotos de un día como hoy en años anteriores.", color = CR.Texto2); return }
    Column {
        Text("Un día como hoy", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
        g.forEach { grupo ->
            val lista = if (corto) grupo.fotos.take(12) else grupo.fotos
            Text("Hace ${if (grupo.hace == 1) "un año" else "${grupo.hace} años"} (${grupo.anio})", fontWeight = FontWeight.Bold, modifier = Modifier.padding(vertical = 6.dp))
            // Filas de 4 (dentro de otra lista no se puede poner una cuadrícula con scroll).
            lista.chunked(4).forEach { fila ->
                Row(horizontalArrangement = Arrangement.spacedBy(3.dp), modifier = Modifier.padding(bottom = 3.dp)) {
                    fila.forEach { f -> Box(Modifier.weight(1f)) { FotoMini(api, f) { abierta = lista to lista.indexOf(f) } } }
                    repeat(4 - fila.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
    abierta?.let { (lista, i) -> FotoVisor(api, lista, i) { abierta = null } }
}

@Composable
private fun FotoAlbumes(api: Api, onOpen: (Api.FotoAlbum) -> Unit) {
    var albumes by remember { mutableStateOf<List<Api.FotoAlbum>>(emptyList()) }
    LaunchedEffect(api.baseUrl) { albumes = runCatching { api.fotoAlbumes() }.getOrDefault(emptyList()) }
    val ctx = LocalContext.current
    LazyVerticalGrid(GridCells.Adaptive(150.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(14.dp),
        contentPadding = PaddingValues(top = 8.dp, bottom = 96.dp)) {
        items(albumes, key = { it.id }) { a ->
            Column(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { onOpen(a) }) {
                AsyncImage(remember(a.portada) { ImageRequest.Builder(ctx).data(api.fotoUrl(a.portada, mini = true)).build() }, contentDescription = a.nombre,
                    contentScale = ContentScale.Crop, modifier = Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(6.dp)).background(CR.AzulPanel))
                Text(a.nombre, fontWeight = FontWeight.Bold, maxLines = 1)
                Text("${a.n} · ${SimpleDateFormat("yyyy", Locale.US).format(Date(a.hasta))}", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
private fun FotoPersonas(api: Api, onOpen: (Api.FotoPersona) -> Unit) {
    val scope = rememberCoroutineScope()
    var personas by remember { mutableStateOf<List<Api.FotoPersona>?>(null) }
    var nombrando by remember { mutableStateOf<Api.FotoPersona?>(null) }
    var nombre by remember { mutableStateOf("") }
    LaunchedEffect(api.baseUrl) { personas = runCatching { api.fotoPersonas() }.getOrDefault(emptyList()) }
    val ctx = LocalContext.current
    if (personas?.isEmpty() == true) Text("Todavía no se han agrupado caras. Se hace de noche, con el servicio de fotos con IA.", color = CR.Texto2, modifier = Modifier.padding(8.dp))
    LazyVerticalGrid(GridCells.Adaptive(110.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(14.dp),
        contentPadding = PaddingValues(top = 8.dp, bottom = 96.dp)) {
        items(personas ?: emptyList(), key = { it.id }) { p ->
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                AsyncImage(remember(p.portada) { ImageRequest.Builder(ctx).data(api.fotoUrl(p.portada, mini = true)).build() }, contentDescription = p.nombre,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(6.dp)).background(CR.AzulPanel).tvFocusable(RoundedCornerShape(6.dp)) { onOpen(p) })
                Text(p.nombre.ifBlank { "Sin nombre" }, fontWeight = FontWeight.Bold, maxLines = 1)
                Text("Ponerle nombre", color = CR.Rojo, style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.clickable { nombre = p.nombre; nombrando = p }.padding(4.dp))
            }
        }
    }
    nombrando?.let { p ->
        AlertDialog(
            onDismissRequest = { nombrando = null },
            title = { Text("¿Quién es?") },
            text = { OutlinedTextField(nombre, { nombre = it.take(60) }, singleLine = true, label = { Text("Nombre") }) },
            confirmButton = {
                TextButton(onClick = {
                    scope.launch {
                        runCatching { api.nombrarPersona(p.id, nombre) }.onSuccess { x -> personas = personas?.map { if (it.id == x.id) x else it } }
                        nombrando = null
                    }
                }) { Text("Guardar") }
            },
            dismissButton = { TextButton(onClick = { nombrando = null }) { Text("Cancelar") } },
        )
    }
}

/** Una foto (o video de la casa) a pantalla completa, con anterior y siguiente. */
@Composable
private fun FotoVisor(api: Api, fotos: List<Api.Foto>, inicio: Int, onClose: () -> Unit) {
    var i by remember { mutableIntStateOf(inicio.coerceIn(0, (fotos.size - 1).coerceAtLeast(0))) }
    val f = fotos.getOrNull(i) ?: return
    val ctx = LocalContext.current
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            if (f.isVideo) {
                key(f.id) {
                    AndroidView({ c -> VideoView(c).apply {
                        setVideoPath(api.fotoUrl(f.id))
                        setMediaController(android.widget.MediaController(c).also { it.setAnchorView(this) })
                        setOnPreparedListener { start() }
                    } }, Modifier.fillMaxSize())
                }
            } else {
                AsyncImage(remember(f.id) { ImageRequest.Builder(ctx).data(api.fotoUrl(f.id)).crossfade(true).build() }, contentDescription = null,
                    contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
            }
            Box(Modifier.align(Alignment.TopEnd).padding(12.dp).tvFocusable(RoundedCornerShape(20.dp), onClick = onClose).padding(8.dp)) {
                Icon(Icons.Filled.Close, "Cerrar", tint = Color.White)
            }
            Row(Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                TvButton("‹", null, primary = false) { if (i > 0) i-- }
                Text(listOfNotNull(SimpleDateFormat("EEEE d 'de' MMMM 'de' yyyy", Locale("es", "CR")).format(Date(f.fecha)), f.albumNombre).joinToString(" · "),
                    color = Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f).padding(horizontal = 8.dp))
                TvButton("›", null, primary = false) { if (i < fotos.size - 1) i++ }
            }
        }
    }
}
