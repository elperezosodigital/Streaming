package cr.ticovibes.app.ui

import cr.ticovibes.app.data.startLibrary
import cr.ticovibes.app.data.item
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cr.ticovibes.app.LiveTvActivity
import cr.ticovibes.app.MultiTvActivity
import cr.ticovibes.app.PlayerActivity
import cr.ticovibes.app.RemoteControl
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale

/*
 * Video y TV en vivo (2026-12), igual en Android y iPhone (la tele con su propio tamaño):
 * guía de programación, canales propios 24/7, ver varios canales a la vez, grabar TV, trivia con los celulares,
 * filas de Inicio que arma el administrador (y las de temporada), escenas compartidas, feed de clips y
 * las opciones del perfil (modo cine, realce de diálogos, clips, Trakt y Letterboxd).
 */

private val hourFmt get() = SimpleDateFormat("h:mm a", Locale("es", "CR"))
fun hourOf(ms: Long): String = hourFmt.format(java.util.Date(ms)).replace("a. m.", "a.m.").replace("p. m.", "p.m.")

// ---------- Canales propios 24/7 ----------

@Composable
fun rememberOwnChannels(api: Api, tick: Int = 0): List<Api.OwnChannel> {
    var list by remember(api.baseUrl, api.authHeader) { mutableStateOf<List<Api.OwnChannel>>(emptyList()) }
    LaunchedEffect(api.baseUrl, api.authHeader, tick) { list = runCatching { api.ownChannels() }.getOrDefault(emptyList()) }
    return list
}

/** Entra al canal: el server dice qué pasa ahora y desde qué segundo; al terminar sigue solo con lo que toca. */
suspend fun playOwnChannel(ctx: Context, api: Api, id: String) {
    val on = runCatching { api.ownChannelNow(id) }.getOrElse {
        Toast.makeText(ctx, it.message ?: "No se pudo conectar con el servidor", Toast.LENGTH_LONG).show(); return
    }
    val lib = RemoteControl.library ?: runCatching { api.startLibrary() }.getOrNull()?.also { RemoteControl.library = it }
    val item = runCatching { api.item(lib, on.itemId) }.getOrNull()
    if (item == null) { Toast.makeText(ctx, "No se encontró lo que pasa en este canal", Toast.LENGTH_LONG).show(); return }
    runCatching { cr.ticovibes.app.MusicService.player(ctx).pause() }
    ctx.startActivity(PlayerActivity.intent(ctx, listOf(item), 0, false)
        .putExtra(PlayerActivity.EXTRA_START_SECONDS, on.offset).putExtra(PlayerActivity.EXTRA_CANAL, id))
}

/** Tarjeta de un canal 24/7: póster de lo que pasa ahora, «Ahora» y «Después». */
@Composable
fun OwnChannelCard(c: Api.OwnChannel, api: Api, width: androidx.compose.ui.unit.Dp, onClick: () -> Unit) {
    Column(Modifier.width(width).padding(6.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f).clip(RoundedCornerShape(8.dp)).tvFocusable(RoundedCornerShape(8.dp), onClick = onClick)) {
            Poster(c.name, c.poster, api, Modifier.fillMaxSize())
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.4f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.85f))))
            Text("24/7", fontSize = 10.sp, fontWeight = FontWeight.Black, color = Color.White,
                modifier = Modifier.padding(6.dp).background(CR.Rojo, RoundedCornerShape(3.dp)).padding(horizontal = 5.dp, vertical = 1.dp))
            Text(c.name, fontWeight = FontWeight.Black, color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.align(Alignment.BottomStart).padding(8.dp))
        }
        c.now?.let { Text("Ahora: ${it.title}", style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp)) }
        c.next?.let { Text("${hourOf(it.start)}: ${it.title}", style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
}

@Composable
fun OwnChannelsRow(api: Api, channels: List<Api.OwnChannel>, title: String = "Canales TicoVibes") {
    if (channels.isEmpty()) return
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    Column {
        Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 8.dp, top = 14.dp))
        LazyRow(contentPadding = PaddingValues(horizontal = 2.dp)) {
            items(channels, key = { "own" + it.id }) { c ->
                OwnChannelCard(c, api, if (Device.isTv) 300.dp else 220.dp) { scope.launch { playOwnChannel(ctx, api, c.id) } }
            }
        }
    }
}

// ---------- Botones de «En vivo»: guía, ver varios, grabaciones y trivia ----------

/** Debajo de los canales: los canales 24/7 y los botones Guía · Ver varios · Grabaciones · Trivia. */
@Composable
fun LiveExtras(api: Api, channels: List<Api.TvChannel>) {
    val own = rememberOwnChannels(api)
    var dialog by remember { mutableStateOf<String?>(null) }
    val hasGuide = channels.any { it.now != null || it.next != null } || own.isNotEmpty()
    val multi = channels.count { it.always } >= 2
    val rec = channels.any { it.grabable }
    OwnChannelsRow(api, own)
    Row(Modifier.padding(start = 6.dp, top = 12.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (hasGuide) TvButton("Guía", Icons.Filled.CalendarMonth, primary = false) { dialog = "guia" }
        if (multi) TvButton("Ver varios", Icons.Filled.GridView, primary = false) { dialog = "varios" }
        if (rec) TvButton("Grabaciones", Icons.Filled.FiberManualRecord, primary = false) { dialog = "grabar" }
        TvButton("Trivia", Icons.Filled.Quiz, primary = false) { dialog = "trivia" }
    }
    when (dialog) {
        "guia" -> GuideDialog(api, channels) { dialog = null }
        "varios" -> MultiViewDialog(api, channels.filter { it.always }) { dialog = null }
        "grabar" -> RecordingsDialog(api) { dialog = null }
        "trivia" -> TriviaDialog(api) { dialog = null }
    }
}

@Composable
private fun BigDialog(onClose: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxWidth(if (Device.isTv) 0.9f else 0.96f).fillMaxHeight(0.92f)
            .background(CR.AzulPanel, RoundedCornerShape(8.dp)).padding(16.dp), content = content)
    }
}

@Composable
private fun DialogHead(title: String, onClose: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Black, modifier = Modifier.weight(1f))
        TvButton("Cerrar", Icons.Filled.Close, primary = false, onClick = onClose)
    }
    Spacer(Modifier.height(10.dp))
}

/** Guía de programación: una fila por canal, cada programa tan ancho como dura (las próximas horas). */
@Composable
fun GuideDialog(api: Api, channels: List<Api.TvChannel>, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var guide by remember { mutableStateOf<Api.Guide?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { runCatching { api.tvGuide(6) }.onSuccess { guide = it }.onFailure { error = "No se pudo traer la guía" } }
    val names = channels.associate { it.id to it.name }
    val byId = channels.associateBy { it.id }
    BigDialog(onClose) {
        DialogHead("Guía de programación", onClose)
        val g = guide
        when {
            error != null -> Text(error!!, color = MaterialTheme.colorScheme.error)
            g == null -> CircularProgressIndicator(color = CR.Dorado)
            g.rows.isEmpty() -> Text("Todavía no hay guía. El administrador la pone en la web: Bibliotecas › TV, canales y filas de Inicio.", color = CR.Texto2)
            else -> {
                val perMin = if (Device.isTv) 5.dp else 3.dp
                val hScroll = rememberScrollState()
                val nameW = if (Device.isTv) 160.dp else 96.dp
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    // Las horas arriba, cada media hora.
                    Row {
                        Spacer(Modifier.width(nameW))
                        Row(Modifier.horizontalScroll(hScroll)) {
                            var t = g.from
                            while (t < g.to) {
                                Text(hourOf(t), color = CR.Texto2, fontSize = 12.sp, modifier = Modifier.width(perMin * 30))
                                t += 1_800_000
                            }
                        }
                    }
                    g.rows.forEach { row ->
                        Row(Modifier.padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(row.name ?: names[row.id] ?: "Canal", fontWeight = FontWeight.Bold, maxLines = 2, fontSize = 13.sp,
                                overflow = TextOverflow.Ellipsis, modifier = Modifier.width(nameW).padding(end = 6.dp))
                            Row(Modifier.horizontalScroll(hScroll)) {
                                var cursor = g.from
                                row.programs.forEach { p ->
                                    val start = maxOf(p.start, cursor)
                                    val stop = minOf(p.stop, g.to)
                                    if (stop <= start) return@forEach
                                    if (start > cursor) Spacer(Modifier.width(perMin * ((start - cursor) / 60_000f)))
                                    val live = p.start <= System.currentTimeMillis() && p.stop > System.currentTimeMillis()
                                    Column(Modifier.width(perMin * ((stop - start) / 60_000f)).height(if (Device.isTv) 64.dp else 52.dp).padding(end = 2.dp)
                                        .background(if (live) CR.Rojo.copy(alpha = 0.35f) else CR.AzulNoche, RoundedCornerShape(4.dp))
                                        .tvFocusable(RoundedCornerShape(4.dp), grow = 1f) {
                                            scope.launch {
                                                if (row.own) playOwnChannel(ctx, api, row.id)
                                                else byId[row.id]?.let { openLiveTv(ctx, api, it) }
                                            }
                                        }.padding(horizontal = 6.dp, vertical = 4.dp)) {
                                        Text(p.title, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text("${hourOf(p.start)} a ${hourOf(p.stop)}", fontSize = 11.sp, color = CR.Texto2, maxLines = 1)
                                    }
                                    cursor = stop
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Elegir 2 o 4 canales (en el celular hasta 2) para verlos a la vez. */
@Composable
fun MultiViewDialog(api: Api, channels: List<Api.TvChannel>, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val phone = !Device.isTv && LocalConfiguration.current.smallestScreenWidthDp < 600
    val max = if (phone) 2 else 4
    var picked by remember { mutableStateOf(listOf<String>()) }
    var busy by remember { mutableStateOf(false) }
    BigDialog(onClose) {
        DialogHead("Ver varios canales", onClose)
        Text(if (phone) "Elija 2 canales. Se oye el que toque." else "Elija 2 o 4 canales. Se oye el que esté marcado.", color = CR.Texto2)
        Spacer(Modifier.height(8.dp))
        LazyColumn(Modifier.weight(1f)) {
            items(channels, key = { it.id }) { c ->
                val on = c.id in picked
                Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1f) {
                    picked = if (on) picked - c.id else if (picked.size < max) picked + c.id else picked
                }.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (on) Icons.Filled.CheckBox else Icons.Filled.CheckBoxOutlineBlank, null, tint = if (on) CR.Rojo else CR.Texto2)
                    Spacer(Modifier.width(10.dp))
                    Text(c.label, modifier = Modifier.weight(1f))
                    c.now?.let { Text(it.title, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 200.dp)) }
                }
            }
        }
        val ok = picked.size == 2 || picked.size == 4
        TvButton(if (busy) "Conectando…" else "Ver ${picked.size} canales", Icons.Filled.GridView, primary = ok) {
            if (!ok || busy) return@TvButton
            busy = true
            scope.launch {
                val chosen = channels.filter { it.id in picked }
                val live = chosen.map { c -> c to runCatching { api.tvLive(c.id) }.getOrNull() }.filter { (_, v) -> v?.live == true && v.type == "hls" && v.url != null }
                busy = false
                if (live.size < 2) { Toast.makeText(ctx, "Hacen falta al menos 2 canales al aire", Toast.LENGTH_LONG).show(); return@launch }
                val use = if (live.size == 3) live.take(2) else live
                runCatching { cr.ticovibes.app.MusicService.player(ctx).pause() }
                ctx.startActivity(MultiTvActivity.intent(ctx, use.map { it.second!!.url!! }, use.map { it.first.name }))
                onClose()
            }
        }
    }
}

/** Grabar TV: las grabaciones programadas y hechas, y el formulario para programar una. */
@Composable
fun RecordingsDialog(api: Api, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<Api.Recordings?>(null) }
    var tick by remember { mutableIntStateOf(0) }
    LaunchedEffect(tick) { data = runCatching { api.recordings() }.getOrNull() }
    var channel by remember { mutableStateOf<String?>(null) }
    var title by remember { mutableStateOf("") }
    var day by remember { mutableIntStateOf(0) } // 0 hoy, 1 mañana, 2 pasado mañana
    var hour by remember { mutableStateOf(SimpleDateFormat("HH:mm", Locale.US).format(java.util.Date(System.currentTimeMillis() + 300_000))) }
    var minutes by remember { mutableIntStateOf(60) }
    var saving by remember { mutableStateOf(false) }
    BigDialog(onClose) {
        DialogHead("Grabar TV en vivo", onClose)
        val d = data
        if (d == null) { CircularProgressIndicator(color = CR.Dorado); return@BigDialog }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            if (!d.ffmpeg) Text("El server necesita ffmpeg para grabar.", color = MaterialTheme.colorScheme.error)
            if (d.channels.isEmpty()) Text("El administrador todavía no marcó canales que se puedan grabar.", color = CR.Texto2)
            else {
                Text("Programar una grabación", fontWeight = FontWeight.Bold)
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    d.channels.forEach { (id, name) -> UnderlineTab(name, channel == id) { channel = id } }
                }
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    listOf("Hoy", "Mañana", "Pasado mañana").forEachIndexed { i, l -> UnderlineTab(l, day == i) { day = i } }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(hour, { hour = it.take(5) }, label = { Text("Hora (24 h)") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.width(140.dp).tvTypeOnClick())
                    OutlinedTextField(title, { title = it.take(100) }, label = { Text("Nombre (opcional)") }, singleLine = true, modifier = Modifier.weight(1f).tvTypeOnClick())
                }
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    listOf(30 to "30 min", 60 to "1 hora", 90 to "1 h 30", 120 to "2 horas", 180 to "3 horas").forEach { (m, l) -> UnderlineTab(l, minutes == m) { minutes = m } }
                }
                TvButton(if (saving) "Guardando…" else "Programar", Icons.Filled.FiberManualRecord) {
                    val ch = channel ?: run { Toast.makeText(ctx, "Elija el canal", Toast.LENGTH_SHORT).show(); return@TvButton }
                    val parts = hour.split(":").mapNotNull { it.trim().toIntOrNull() }
                    if (parts.size != 2 || parts[0] !in 0..23 || parts[1] !in 0..59) { Toast.makeText(ctx, "Ponga la hora así: 20:30", Toast.LENGTH_SHORT).show(); return@TvButton }
                    val cal = Calendar.getInstance().apply {
                        add(Calendar.DAY_OF_YEAR, day); set(Calendar.HOUR_OF_DAY, parts[0]); set(Calendar.MINUTE, parts[1]); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
                    }
                    val start = maxOf(cal.timeInMillis, System.currentTimeMillis())
                    saving = true
                    scope.launch {
                        runCatching { api.record(ch, start, start + minutes * 60_000L, title.trim()) }
                            .onSuccess { Toast.makeText(ctx, "Grabación programada", Toast.LENGTH_SHORT).show(); title = ""; tick++ }
                            .onFailure { Toast.makeText(ctx, it.message ?: "No se pudo programar", Toast.LENGTH_LONG).show() }
                        saving = false
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            Text("Grabaciones", fontWeight = FontWeight.Bold)
            if (d.list.isEmpty()) Text("Todavía no hay grabaciones. Al terminar, cada una aparece en la biblioteca «Grabaciones de TV».", color = CR.Texto2)
            d.list.forEach { r ->
                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("${r.title} · ${r.channelName}", fontWeight = FontWeight.SemiBold)
                        val st = when (r.status) { "programada" -> "Programada"; "grabando" -> "Grabando ahora"; "lista" -> "Lista (en Grabaciones de TV)"
                            "cancelada" -> "Cancelada"; else -> "No se pudo" + (r.error?.let { ": $it" } ?: "") }
                        Text("${SimpleDateFormat("EEE d MMM", Locale("es", "CR")).format(java.util.Date(r.start))}, ${hourOf(r.start)} a ${hourOf(r.end)} · $st",
                            color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    }
                    if (r.status == "programada" || r.status == "grabando") TvButton(if (r.status == "grabando") "Detener" else "Cancelar", Icons.Filled.Close, primary = false) {
                        scope.launch { runCatching { api.cancelRecording(r.id) }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }; tick++ }
                    }
                }
            }
        }
    }
}

// ---------- Trivia (la tele muestra el código; los celulares contestan) ----------

@Composable
fun TriviaDialog(api: Api, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var game by remember { mutableStateOf<Api.Trivia?>(null) }
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    // Mientras hay juego, se pregunta cada segundo cómo va.
    LaunchedEffect(game?.code) {
        val c = game?.code ?: return@LaunchedEffect
        while (true) { delay(1000); runCatching { api.triviaGet(c) }.onSuccess { game = it } }
    }
    fun act(block: suspend () -> Api.Trivia) {
        if (busy) return
        busy = true
        scope.launch { runCatching { block() }.onSuccess { game = it }.onFailure { Toast.makeText(ctx, it.message ?: "No se pudo", Toast.LENGTH_LONG).show() }; busy = false }
    }
    val close: () -> Unit = {
        val g = game
        if (g != null && !g.isHost) scope.launch { api.triviaLeave(g.code) }
        onClose()
    }
    BigDialog(close) {
        DialogHead("Trivia de la biblioteca", close)
        val g = game
        if (g == null) {
            Text("Preguntas de las películas y series de TicoVibes (año, director, reparto, de qué trata). La tele muestra el código y cada quien contesta desde su celular.",
                color = CR.Texto2)
            Spacer(Modifier.height(12.dp))
            TvButton("Armar un juego aquí", Icons.Filled.Tv) { act { api.triviaCreate(10) } }
            Spacer(Modifier.height(18.dp))
            Text("¿Ya hay un juego en la tele? Ponga el código:", fontWeight = FontWeight.Bold)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(code, { code = it.filter(Char::isDigit).take(4) }, singleLine = true, placeholder = { Text("1234") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword), modifier = Modifier.width(140.dp).tvTypeOnClick())
                TvButton("Entrar", Icons.Filled.Login) { if (code.length == 4) act { api.triviaJoin(code) } }
            }
            return@BigDialog
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) { TriviaBoard(api, g, busy) { action -> act(action) } }
    }
}

@Composable
private fun TriviaBoard(api: Api, g: Api.Trivia, busy: Boolean, act: (suspend () -> Api.Trivia) -> Unit) {
    val big = Device.isTv || g.isHost
    when (g.state) {
        "espera" -> {
            Text("Código", color = CR.Texto2, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
            Text(g.code, fontSize = if (big) 72.sp else 44.sp, fontWeight = FontWeight.Black, fontFamily = FontFamily.Monospace, letterSpacing = 10.sp,
                color = CR.Rojo, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
            Text(if (g.isHost) "En el celular: TicoVibes › En vivo › Trivia › ponga este código." else "Esperando a que ${g.hostName} empiece…",
                color = CR.Texto2, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
            Spacer(Modifier.height(12.dp))
            Text(if (g.players.isEmpty()) "Todavía no ha entrado nadie." else "Jugando: " + g.players.joinToString(", ") { it.name })
            if (g.isHost) {
                Spacer(Modifier.height(12.dp))
                TvButton(if (busy) "…" else "Empezar (${g.total} preguntas)", Icons.Filled.PlayArrow, primary = g.players.isNotEmpty()) {
                    if (g.players.isNotEmpty()) act { api.triviaControl(g.code, "empezar") }
                }
            }
        }
        "pregunta", "respuesta" -> {
            val q = g.question ?: return
            Text("Pregunta ${g.index + 1} de ${g.total}" + (g.timeLeft?.let { " · quedan $it s" } ?: ""), color = CR.Texto2)
            Text(q.text, fontSize = if (big) 28.sp else 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(vertical = 8.dp))
            q.detail?.let { Text(it, color = CR.Texto2, maxLines = 6, overflow = TextOverflow.Ellipsis) }
            Spacer(Modifier.height(8.dp))
            val letters = listOf("A", "B", "C", "D")
            q.options.forEachIndexed { i, opt ->
                val right = q.answer == i
                val mine = g.myChoice == i
                val bg = when {
                    q.answer != null && right -> CR.Verde
                    q.answer != null && mine -> Color(0xFFB00020)
                    mine -> CR.Rojo
                    else -> CR.AzulNoche
                }
                val canAnswer = !g.isHost && g.joined && g.state == "pregunta" && g.myChoice == null
                Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).background(bg, RoundedCornerShape(6.dp))
                    .then(if (canAnswer) Modifier.tvFocusable(RoundedCornerShape(6.dp), grow = 1.02f) { act { api.triviaAnswer(g.code, g.index, i) } } else Modifier)
                    .padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(letters.getOrElse(i) { "" }, fontWeight = FontWeight.Black, modifier = Modifier.width(28.dp))
                    Text(opt, fontSize = if (big) 20.sp else 16.sp)
                }
            }
            if (!g.isHost && g.myChoice != null && g.state == "pregunta") Text("Listo, ya contestó. Esperando a los demás…", color = CR.Texto2)
            val answered = g.players.count { it.answered }
            Text("Contestaron $answered de ${g.players.size}", color = CR.Texto2, modifier = Modifier.padding(top = 6.dp))
            if (g.state == "respuesta") Scores(g)
            if (g.isHost) TvButton(if (g.state == "pregunta") "Cerrar la pregunta" else if (g.index + 1 >= g.total) "Ver resultados" else "Siguiente pregunta",
                Icons.Filled.SkipNext, modifier = Modifier.padding(top = 10.dp)) { act { api.triviaControl(g.code, "siguiente") } }
        }
        else -> { // fin
            Text("¡Terminó!", fontSize = 30.sp, fontWeight = FontWeight.Black)
            g.players.firstOrNull()?.let { Text("Ganó ${it.name} con ${it.score} puntos", fontSize = 20.sp, color = CR.Rojo) }
            Scores(g)
            if (g.isHost) TvButton("Otra ronda", Icons.Filled.Refresh, modifier = Modifier.padding(top = 10.dp)) { act { api.triviaControl(g.code, "otra") } }
        }
    }
}

@Composable
private fun Scores(g: Api.Trivia) {
    Column(Modifier.padding(top = 10.dp)) {
        g.players.forEachIndexed { i, p ->
            Row(Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
                Text("${i + 1}. ${p.name}" + (if (p.me) " (usted)" else ""), fontWeight = if (p.me) FontWeight.Bold else FontWeight.Normal, modifier = Modifier.weight(1f))
                p.ok?.let { Text(if (it) "✓ " else "✗ ", color = if (it) CR.Verde else Color(0xFFFF8A80)) }
                Text("${p.score}", fontWeight = FontWeight.Bold)
            }
        }
    }
}

// ---------- Filas de Inicio (orden del administrador), escenas compartidas ----------

@Composable
fun rememberHomeRows(api: Api, tick: Int): List<Api.HomeRow>? {
    var rows by remember(api.baseUrl, api.authHeader) { mutableStateOf<List<Api.HomeRow>?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader, tick) { runCatching { api.homeRows() }.onSuccess { rows = it } }
    return rows
}

@Composable
fun rememberSharedScenes(api: Api, tick: Int): List<Api.Scene> {
    var list by remember(api.baseUrl, api.authHeader) { mutableStateOf<List<Api.Scene>>(emptyList()) }
    LaunchedEffect(api.baseUrl, api.authHeader, tick) { runCatching { api.scenes() }.onSuccess { list = it.second } }
    return list
}

/** Tarjeta de una escena que mandó un amigo: se ve tal cual (máximo un minuto). */
@Composable
fun SceneCard(s: Api.Scene, api: Api, width: androidx.compose.ui.unit.Dp) {
    val ctx = LocalContext.current
    Column(Modifier.width(width).padding(6.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f).clip(RoundedCornerShape(8.dp)).tvFocusable(RoundedCornerShape(8.dp)) {
            s.url?.let { ctx.startActivity(LiveTvActivity.clipIntent(ctx, it, s.title)) }
        }) {
            Poster(s.title, s.poster, api, Modifier.fillMaxSize())
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.4f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.85f))))
            Icon(Icons.Filled.PlayCircle, null, tint = Color.White, modifier = Modifier.align(Alignment.Center).size(40.dp))
            Text("${s.length} s", fontSize = 11.sp, color = Color.White, modifier = Modifier.align(Alignment.BottomEnd).padding(6.dp))
        }
        Text(s.title, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(listOfNotNull(s.from?.let { "De $it" }, s.note).joinToString(" · ").ifEmpty { "Escena" }, style = MaterialTheme.typography.bodySmall,
            color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

// ---------- Feed vertical de clips (pestaña opcional del celular) ----------

/** Clips cortos (escenas de los amigos y pedazos de tráileres) a pantalla completa, deslizando hacia arriba. */
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@Composable
fun ClipsFeed(api: Api, lib: Library?, nav: Nav) {
    val ctx = LocalContext.current
    var clips by remember { mutableStateOf<List<Api.Clip>?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader) { clips = runCatching { api.clips() }.getOrDefault(emptyList()) }
    val list = clips
    if (list == null) { Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }; return }
    if (list.isEmpty()) {
        Box(Modifier.fillMaxSize().padding(24.dp), Alignment.Center) {
            Text("Todavía no hay clips: aparecen las escenas que le compartan sus amigos y los tráileres de la biblioteca.", color = CR.Texto2, textAlign = TextAlign.Center)
        }
        return
    }
    val player = remember {
        val http = androidx.media3.datasource.DefaultHttpDataSource.Factory().setDefaultRequestProperties(api.headers)
        androidx.media3.exoplayer.ExoPlayer.Builder(ctx)
            .setMediaSourceFactory(androidx.media3.exoplayer.source.DefaultMediaSourceFactory(http)).build()
            .apply { repeatMode = androidx.media3.common.Player.REPEAT_MODE_ONE }
    }
    DisposableEffect(Unit) {
        runCatching { cr.ticovibes.app.MusicService.player(ctx).pause() }
        onDispose { player.release() }
    }
    val pager = rememberPagerState { list.size }
    LaunchedEffect(pager.currentPage) {
        val c = list[pager.currentPage]
        player.setMediaItem(androidx.media3.common.MediaItem.fromUri(c.url))
        player.prepare()
        player.play()
    }
    VerticalPager(pager, Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp)).background(Color.Black), key = { list[it].kind + list[it].id }) { page ->
        val c = list[page]
        Box(Modifier.fillMaxSize()) {
            if (page == pager.currentPage) AndroidView({ context ->
                androidx.media3.ui.PlayerView(context).apply { useController = false; this.player = player; setBackgroundColor(android.graphics.Color.BLACK) }
            }, Modifier.fillMaxSize(), update = { it.player = player })
            else Poster(c.title, c.poster, api, Modifier.fillMaxSize())
            Box(Modifier.fillMaxWidth().align(Alignment.BottomCenter).background(Brush.verticalGradient(0f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.85f)))
                .padding(start = 16.dp, end = 16.dp, top = 40.dp, bottom = 96.dp)) {
                Column {
                    Text(if (c.kind == "escena") "ESCENA" else "TRÁILER", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.White.copy(alpha = 0.8f), letterSpacing = 1.5.sp)
                    Text(c.title, fontSize = 22.sp, fontWeight = FontWeight.Black, color = Color.White, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    c.sub?.let { Text(it, color = Color.White.copy(alpha = 0.85f), maxLines = 2, overflow = TextOverflow.Ellipsis) }
                    ResolveIds(api, lib, remember(c.itemId) { listOf(c.itemId) })
                    val item = lib?.byId(c.itemId)
                    if (item != null) TvButton("Ver completa", Icons.Filled.PlayArrow, modifier = Modifier.padding(top = 10.dp)) {
                        player.pause()
                        if (item.isEpisode && item.seriesKey != null) nav.openSeries(item.seriesKey) else nav.openMovie(item)
                    }
                }
            }
        }
    }
}

// ---------- Protector de pantalla dentro de la app (Fire TV) ----------

/** Fondos de películas y series, uno cada 12 segundos. Cualquier botón lo quita. */
@Composable
fun TvScreensaver(api: Api) {
    var list by remember { mutableStateOf<List<Api.Backdrop>>(emptyList()) }
    var i by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) { list = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { api.backdropsBlocking() } }
    LaunchedEffect(list) { while (list.isNotEmpty()) { delay(12_000); i++ } }
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        val f = list.getOrNull(i % maxOf(1, list.size))
        androidx.compose.animation.Crossfade(f, animationSpec = androidx.compose.animation.core.tween(1500), label = "fondo") { b ->
            Box(Modifier.fillMaxSize()) {
                if (b != null) {
                    Poster(b.title, b.image, api, Modifier.fillMaxSize())
                    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.55f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.9f))))
                    Column(Modifier.align(Alignment.BottomStart).padding(48.dp)) {
                        Text(b.title + (b.year?.let { " ($it)" } ?: ""), fontSize = 36.sp, fontWeight = FontWeight.Black, color = Color.White)
                        b.tagline?.let { Text(it, fontSize = 18.sp, color = Color.White.copy(alpha = 0.85f)) }
                    }
                } else Text("TicoVibes", fontSize = 40.sp, fontWeight = FontWeight.Black, color = Color.White, modifier = Modifier.align(Alignment.Center))
            }
        }
        Text(hourOf(System.currentTimeMillis()), fontSize = 22.sp, color = Color.White.copy(alpha = 0.85f),
            modifier = Modifier.align(Alignment.TopEnd).padding(36.dp))
    }
}

// ---------- Perfil: modo cine, realce de diálogos, clips, mis escenas, Trakt y Letterboxd ----------

@Composable
fun VideoTvSettings(api: Api, prefs: Prefs, p: cr.ticovibes.app.data.VideoPrefs, save: (cr.ticovibes.app.data.VideoPrefs) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    @Composable
    fun Switchy(title: String, sub: String, on: Boolean, onChange: (Boolean) -> Unit) {
        Row(Modifier.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(title, fontWeight = FontWeight.Bold)
                Text(sub, style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            }
            Switch(on, onChange, colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
        }
    }
    Column {
        Switchy("Modo cine", "Antes de una película pasan tráilers de otras películas de la biblioteca.", p.cinema) { save(p.copy(cinema = it)) }
        if (p.cinema) Row(Modifier.horizontalScroll(rememberScrollState())) {
            listOf(1, 2, 3).forEach { n -> UnderlineTab(if (n == 1) "1 tráiler" else "$n tráilers", p.cinemaCount == n) { save(p.copy(cinemaCount = n)) } }
        }
        Switchy("Realce de diálogos y volumen parejo", "Las voces más claras y sin brincos de volumen. El server rearma el audio (tarda unos segundos en empezar).",
            p.dialogBoost) { save(p.copy(dialogBoost = it)) }
        if (!Device.isTv) Switchy("Pestaña «Clips»", "Escenas de sus amigos y tráileres en un feed vertical, deslizando hacia arriba.", p.clipsFeed) { save(p.copy(clipsFeed = it)) }

        // Mis escenas guardadas
        var mine by remember { mutableStateOf<List<Api.Scene>>(emptyList()) }
        var sceneTick by remember { mutableIntStateOf(0) }
        LaunchedEffect(sceneTick) { runCatching { api.scenes() }.onSuccess { mine = it.first } }
        if (mine.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            Text("Mis escenas", fontWeight = FontWeight.Bold)
            mine.forEach { s ->
                Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(s.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${s.length} s · " + when (s.status) { "lista" -> "Lista"; "error" -> "No se pudo cortar"; else -> "Cortándose en el server…" },
                            style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                    }
                    if (s.url != null) TvButton("Ver", Icons.Filled.PlayArrow, primary = false) { ctx.startActivity(LiveTvActivity.clipIntent(ctx, s.url, s.title)) }
                    Spacer(Modifier.width(6.dp))
                    TvButton("Borrar", Icons.Filled.Delete, primary = false) { scope.launch { runCatching { api.deleteScene(s.id) }; sceneTick++ } }
                }
            }
        }

        // Trakt
        var trakt by remember { mutableStateOf<Api.TraktStatus?>(null) }
        LaunchedEffect(Unit) { trakt = runCatching { api.trakt() }.getOrNull() }
        // Mientras espera el código, se revisa cada 5 s si ya lo aprobó.
        LaunchedEffect(trakt?.code) { while (trakt?.code != null) { delay(5000); runCatching { api.trakt() }.onSuccess { trakt = it } } }
        val t = trakt
        if (t != null && t.configured) {
            Spacer(Modifier.height(10.dp))
            Text("Trakt", fontWeight = FontWeight.Bold)
            when {
                t.connected -> {
                    Text("Conectado" + (t.name?.let { " como $it" } ?: "") + ". Lo que termina de ver se marca solo en Trakt.", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TvButton("Mandar todo lo visto", Icons.Filled.Sync, primary = false) {
                            scope.launch { runCatching { api.traktSync() }.onSuccess { Toast.makeText(ctx, "Listo: se mandó lo visto a Trakt", Toast.LENGTH_SHORT).show() }
                                .onFailure { Toast.makeText(ctx, it.message ?: "Trakt no respondió", Toast.LENGTH_LONG).show() } }
                        }
                        TvButton("Desconectar", Icons.Filled.LinkOff, primary = false) { scope.launch { runCatching { api.traktDisconnect() }.onSuccess { trakt = it } } }
                    }
                }
                t.code != null -> {
                    Text("Entre a ${t.url ?: "trakt.tv/activate"} y ponga este código:", color = CR.Texto2)
                    Text(t.code, fontSize = 30.sp, fontWeight = FontWeight.Black, fontFamily = FontFamily.Monospace, color = CR.Rojo, letterSpacing = 4.sp)
                }
                else -> {
                    t.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    TvButton("Conectar Trakt", Icons.Filled.Link, primary = false) {
                        scope.launch { runCatching { api.traktConnect() }.onSuccess { trakt = it }.onFailure { Toast.makeText(ctx, it.message ?: "Trakt no respondió", Toast.LENGTH_LONG).show() } }
                    }
                }
            }
        }

        // Letterboxd
        Spacer(Modifier.height(10.dp))
        Text("Letterboxd", fontWeight = FontWeight.Bold)
        Text("Baje sus películas vistas (con fecha y su calificación) en un archivo CSV para importarlo en letterboxd.com/import.",
            style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        TvButton("Bajar CSV para Letterboxd", Icons.Filled.Download, primary = false) {
            runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(api.letterboxdUrl()))) }
                .onFailure { Toast.makeText(ctx, "Este aparato no tiene navegador: bájelo desde la web, en Perfil.", Toast.LENGTH_LONG).show() }
        }
    }
}
