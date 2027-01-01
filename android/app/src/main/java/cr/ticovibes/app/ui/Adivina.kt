package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Login
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.media3.exoplayer.ExoPlayer
import cr.ticovibes.app.MusicService
import cr.ticovibes.app.RemoteControl
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Adivina la canción: suenan 10 segundos de una canción de la familia y hay 4 opciones. Solo o en grupo con un
 * código (la tele muestra el juego y cada quien contesta desde su celular). Más rápido, más puntos.
 * Igual que en el iPhone (UI/AdivinaView.swift) y la web.
 */
@Composable
fun AdivinaScreen(api: Api) {
    var game by remember { mutableStateOf<String?>(null) }
    val g = game
    if (g != null) { AdivinaGame(api, g) { game = null }; return }
    val scope = rememberCoroutineScope()
    var rounds by remember { mutableIntStateOf(10) }
    var from by remember { mutableStateOf("familia") }
    var code by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    fun create(mode: String, plays: Boolean = false) = scope.launch {
        runCatching { api.adivinaCreate(mode, rounds, from, plays) }.onSuccess { game = it.code; error = null }.onFailure { error = it.message }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Suenan 10 segundos de una canción de TicoVibes y hay 4 opciones. Más rápido, más puntos.", color = CR.Texto2)
        Text("Rondas", fontWeight = FontWeight.Bold)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(5, 10, 15, 20).forEach { n -> TvButton("$n", null, primary = rounds == n) { rounds = n } }
        }
        Text("Música", fontWeight = FontWeight.Bold)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TvButton("La de la familia", null, primary = from == "familia") { from = "familia" }
            TvButton("Mi biblioteca", null, primary = from == "mia") { from = "mia" }
        }
        TvButton("Jugar solo", Icons.Filled.PlayArrow) { create("solo") }
        TvButton(if (Device.isTv) "Partida en grupo (esta tele muestra el juego)" else "Partida en grupo (esta pantalla muestra el juego)", Icons.Filled.Tv, primary = false) { create("grupo") }
        TvButton("Partida en grupo (y yo juego)", Icons.Filled.Groups, primary = false) { create("grupo", true) }
        Spacer(Modifier.height(8.dp))
        Text("Unirme a una partida", fontWeight = FontWeight.Bold)
        Text("Escriba el código que sale en la tele y conteste desde aquí.", color = CR.Texto2)
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(code, { code = it.filter(Char::isDigit).take(4) }, label = { Text("Código (4 números)") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), keyboardActions = closeKeyboard(),
                shape = RoundedCornerShape(6.dp), modifier = Modifier.width(220.dp).tvTypeOnClick())
            Spacer(Modifier.width(10.dp))
            TvButton("Unirme", Icons.AutoMirrored.Filled.Login) { if (code.length == 4) { game = code } else { error = "El código tiene 4 números." } }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
private fun AdivinaGame(api: Api, code: String, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var v by remember { mutableStateOf<Api.Adivina?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var clipFor by remember { mutableStateOf("") }
    var roundEnd by remember { mutableLongStateOf(0L) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val clip = remember { mutableStateOf<ExoPlayer?>(null) }
    DisposableEffect(Unit) { onDispose { clip.value?.release(); clip.value = null } }

    fun show(n: Api.Adivina) {
        val old = v
        if (old != null && n.version < old.version) return
        v = n
        if (n.phase == "sonando") roundEnd = System.currentTimeMillis() + n.leftMs
        // El fragmento suena en la tele (quien creó la partida) o, si juega solo, en este aparato.
        val plays = n.isHost || n.mode == "solo"
        val key = "${n.code}:${n.round}"
        if (n.phase == "sonando" && plays && clipFor != key && n.clip != null) {
            clipFor = key
            MusicService.pause() // que no se mezcle con la música
            clip.value?.release()
            clip.value = MusicService.newTailPlayer(ctx).also { p ->
                p.setMediaItem(androidx.media3.common.MediaItem.fromUri(api.adivinaClipUrl(n.clip)))
                p.prepare()
                p.play()
            }
        }
        if (n.phase == "lobby" || n.phase == "final") clip.value?.pause()
    }
    fun send(action: String, body: org.json.JSONObject = org.json.JSONObject()) = scope.launch {
        runCatching { api.adivinaAction(code, action, body) }.onSuccess { show(it) }.onFailure { error = it.message }
    }
    fun leave() = scope.launch { api.adivinaLeave(code); onClose() }

    LaunchedEffect(code) {
        val first = runCatching {
            val cur = api.adivina(code)
            if (!cur.joined && !cur.isHost) api.adivinaAction(code, "unirse") else cur
        }
        first.onSuccess { show(it) }.onFailure { error = it.message; return@LaunchedEffect }
        while (isActive) {
            val ver = v?.version ?: break
            val n = runCatching { api.adivina(code, ver) }.getOrNull()
            if (n == null) { delay(2000); continue }
            if (n.ended) { error = "La partida terminó."; clip.value?.pause(); break }
            show(n)
        }
    }
    LaunchedEffect(v?.phase) { while (v?.phase == "sonando") { now = System.currentTimeMillis(); delay(250) } }

    val s = v
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        error?.let {
            Text(it, color = MaterialTheme.colorScheme.error)
            TvButton("Volver", Icons.AutoMirrored.Filled.ArrowBack, primary = false) { onClose() }
        }
        if (s == null) { if (error == null) CircularProgressIndicator(color = CR.Dorado); return@Column }
        if (s.mode == "grupo") Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Código ", color = CR.Texto2)
            Text(s.code.toList().joinToString(" "), fontSize = if (Device.isTv) 52.sp else 36.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace, color = CR.Rojo)
        }
        if (s.phase == "lobby") {
            Text("Entren a TicoVibes en el celular → Música → Adivina la canción → Unirme, con el código ${s.code}.", color = CR.Texto2)
            Text(if (s.players.isEmpty()) "Todavía no hay jugadores" else "Jugadores (${s.players.size})", fontWeight = FontWeight.Bold)
            Scores(s)
            if (s.isHost) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (s.players.isNotEmpty()) TvButton("Empezar", Icons.Filled.PlayArrow) { send("empezar") }
                    if (!s.joined) TvButton("Yo también juego", Icons.Filled.PersonAdd, primary = false) { send("unirse") }
                }
            } else {
                Text("Esperando a que empiece…", color = CR.Texto2)
                TvButton("Salir", null, primary = false) { leave() }
            }
            return@Column
        }
        val open = s.phase != "sonando"
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Ronda ${s.round + 1} de ${s.rounds}", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
            if (!open) Text("  · ${((roundEnd - now + 999) / 1000).coerceAtLeast(0)} s", color = CR.Texto2)
        }
        s.options.forEachIndexed { i, label ->
            val mine = s.mine?.choice == i
            val right = open && s.correct == i
            val wrong = open && mine && s.correct != i
            val bg = when { right -> Color(0xFF2E7D32); wrong -> Color(0xFFC62828); mine -> CR.Rojo.copy(alpha = 0.35f); else -> CR.AzulPanel }
            val enabled = !open && s.joined && s.mine == null
            Text("${"ABCD"[i]}. $label", fontWeight = FontWeight.SemiBold, color = if (right || wrong) Color.White else CR.Blanco,
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp))
                    .then(if (enabled) Modifier.tvFocusable(RoundedCornerShape(8.dp), grow = 1.02f) {
                        send("responder", org.json.JSONObject().put("ronda", s.round).put("opcion", i))
                    } else Modifier)
                    .background(bg, RoundedCornerShape(8.dp)).padding(16.dp))
        }
        if (s.mine != null && !open) Text("Respuesta enviada. Esperando a los demás…", color = CR.Texto2)
        if (open && s.song != null) {
            ResolveIds(api, RemoteControl.library, remember(s.song) { listOf(s.song) })
            val it = RemoteControl.library?.byId(s.song)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Poster(it?.title ?: "", "${api.baseUrl}/art/${s.song}", api, Modifier.size(64.dp).clip(RoundedCornerShape(6.dp)), Icons.Filled.MusicNote)
                Spacer(Modifier.width(12.dp))
                Column {
                    Text(it?.title ?: s.options.getOrNull(s.correct ?: 0) ?: "", fontWeight = FontWeight.Bold)
                    it?.artist?.let { a -> Text(a, color = CR.Texto2) }
                    s.mine?.let { m -> Text(if (m.ok) "¡Bien! +${m.points} puntos" else "Esta vez no", color = if (m.ok) Color(0xFF66BB6A) else Color(0xFFEF5350)) }
                }
            }
        }
        Text(if (s.phase == "final") "Resultado final" else "Puntos", fontWeight = FontWeight.Bold)
        Scores(s)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (s.isHost) {
                if (s.phase == "sonando") TvButton("Cerrar la ronda", null, primary = false) { send("siguiente") }
                if (s.phase == "resultado") TvButton("Siguiente canción", Icons.Filled.SkipNext) { send("siguiente") }
                if (s.phase == "final") TvButton("Jugar otra vez", Icons.Filled.Replay) { leave() }
                if (s.phase != "final") TvButton("Terminar", Icons.Filled.Close, primary = false) { leave() }
            } else if (s.phase == "final") TvButton("Salir", null) { leave() }
        }
    }
}

@Composable
private fun Scores(s: Api.Adivina) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        s.players.forEachIndexed { i, p ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${i + 1}. ${p.name}", fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.width(8.dp))
                Text("${p.score} pts", color = CR.Texto2)
                Spacer(Modifier.width(8.dp))
                when {
                    p.last != null -> Text(if (p.last.ok) "✓ +${p.last.points}" else "✗", color = if (p.last.ok) Color(0xFF66BB6A) else Color(0xFFEF5350))
                    s.phase == "sonando" && p.answered -> Text("· contestó", color = CR.Texto2)
                }
            }
        }
    }
}
