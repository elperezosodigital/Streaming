package cr.ticovibes.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import coil.compose.AsyncImage
import cr.ticovibes.app.FiestaHost
import cr.ticovibes.app.data.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Fiesta y karaoke en el Fire TV: la tele es la pantalla (QR, letra y fila) y toca la música; los celulares piden
// canciones y uno a la vez sirve de micrófono. El sonido y la medición del retraso están en FiestaHost.kt.

/** La pestaña de Música → «Fiesta y karaoke»: abrir una fiesta o volver a la que ya estaba abierta. */
@Composable
fun TvFiestaStart(library: Library, api: Api) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var mine by remember { mutableStateOf<FiestaState?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(open) { if (!open) mine = runCatching { api.fiestas().mine?.takeIf { it.isHost && !it.ended } }.getOrNull() }
    fun go(load: suspend () -> FiestaState) {
        if (busy) return
        busy = true; error = null
        scope.launch {
            runCatching { load() }.onSuccess { FiestaHost.start(ctx, api, it); open = true }.onFailure { error = it.message }
            busy = false
        }
    }
    if (open) TvFiesta(library, api) { FiestaHost.stop(); open = false }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = 12.dp).widthIn(max = 820.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text("Karaoke con la letra en la tele y el celular de micrófono", fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Text("1. Abra la fiesta aquí: sale un código.\n2. En la app de TicoVibes del celular (iPhone o Android): Música → Fiesta y karaoke, y escriba el código.\n" +
            "3. Pida una canción y toque «Cantar con este celular».\n4. Si el sonido sale por un parlante Bluetooth, póngase audífonos en el celular para cantar a tiempo.",
            fontSize = 18.sp, lineHeight = 27.sp, color = CR.Texto2)
        mine?.let { m -> TvButton("Volver a la fiesta ${m.code}", Icons.Filled.Celebration) { go { m } } }
        TvButton(if (mine == null) "Abrir la fiesta" else "Abrir una fiesta nueva", Icons.Filled.Celebration, primary = mine == null) { go { api.fiestaOpen() } }
        if (busy) CircularProgressIndicator(Modifier.size(24.dp), color = CR.Dorado)
        error?.let { Text(it, color = CR.Rojo) }
    }
}

/** La fiesta a pantalla completa. Atrás la deja abierta (los celulares siguen dentro); «Terminar» la cierra para todos. */
@Composable
private fun TvFiesta(library: Library, api: Api, onClose: () -> Unit) {
    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val s = FiestaHost.state
        val scope = rememberCoroutineScope()
        val view = LocalView.current
        DisposableEffect(Unit) { view.keepScreenOn = true; onDispose { view.keepScreenOn = false } }
        @Suppress("DEPRECATION")
        val owner = androidx.compose.ui.platform.LocalLifecycleOwner.current
        DisposableEffect(owner) {
            val o = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_STOP) FiestaHost.pause() } // se fue a otra app
            owner.lifecycle.addObserver(o)
            onDispose { owner.lifecycle.removeObserver(o) }
        }
        LaunchedEffect(s?.ended) { if (s == null || s.ended) onClose() }
        BackHandler { onClose() }
        val focus = remember { FocusRequester() }
        LaunchedEffect(Unit) { delay(150); runCatching { focus.requestFocus() } }

        val id = s?.current
        ResolveIds(api, library, remember(id, s?.queue) { (listOfNotNull(id) + s?.queue.orEmpty()).distinct() })
        val song = id?.let { library.byId(it) }
        val title = song?.title ?: "Canción"
        var lyrics by remember { mutableStateOf<Api.Lyrics?>(null) }
        var loading by remember { mutableStateOf(false) }
        LaunchedEffect(id) {
            lyrics = null
            if (id == null) return@LaunchedEffect
            loading = true
            lyrics = runCatching { api.lyrics(id) }.getOrNull()
            loading = false
        }
        var position by remember { mutableLongStateOf(0L) }
        LaunchedEffect(Unit) { while (true) { position = FiestaHost.heardMs(); delay(40) } }

        Box(Modifier.fillMaxSize().background(CR.AzulNoche)) {
            if (id != null) Poster(title, "${api.baseUrl}/art/$id", api, Modifier.fillMaxSize().alpha(0.25f), Icons.Filled.MusicNote)
            Box(Modifier.fillMaxSize().background(Brush.linearGradient(listOf(colorFor(title).copy(alpha = 0.5f), Color.Black.copy(alpha = 0.8f)))))
            Row(Modifier.fillMaxSize().padding(horizontal = 40.dp, vertical = 24.dp)) {
                // Izquierda: cómo entrar, quién canta y los botones.
                Column(Modifier.width(290.dp).fillMaxHeight().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (s != null) AsyncImage(api.fiestaQr(s.code), "Código QR de la fiesta",
                            Modifier.size(124.dp).clip(RoundedCornerShape(6.dp)).background(Color.White).padding(4.dp))
                        Spacer(Modifier.width(14.dp))
                        Column {
                            Text(s?.code ?: "", fontSize = 38.sp, fontWeight = FontWeight.ExtraBold, color = Color.White)
                            Text("Cámara: pedir canciones.\nApp: pedir y cantar.", fontSize = 13.sp, lineHeight = 17.sp, color = CR.Texto2)
                        }
                    }
                    Singer(s)
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.padding(vertical = 4.dp, horizontal = 4.dp)) {
                        RoundControl(if (FiestaHost.playing) Icons.Filled.Pause else Icons.Filled.PlayArrow, if (FiestaHost.playing) "Pausa" else "Reproducir", 54.dp,
                            main = true, modifier = Modifier.focusRequester(focus)) { FiestaHost.playPause() }
                        RoundControl(Icons.Filled.SkipNext, "Siguiente", 54.dp) { FiestaHost.next() }
                    }
                    Level("Voz", "${(FiestaHost.micVolume * 100).toInt()} %", { FiestaHost.setMic(FiestaHost.micVolume - 0.25f) }) { FiestaHost.setMic(FiestaHost.micVolume + 0.25f) }
                    Level("Letra", "${if (FiestaHost.lyricsAdjust > 0) "+" else ""}${FiestaHost.lyricsAdjust} ms", { FiestaHost.setLyrics(FiestaHost.lyricsAdjust - 50) }) { FiestaHost.setLyrics(FiestaHost.lyricsAdjust + 50) }
                    TvButton(if (FiestaHost.measuring) "Midiendo…" else "Medir el retraso", Icons.Filled.GraphicEq, primary = false, modifier = Modifier.fillMaxWidth()) { FiestaHost.measure() }
                    TvButton("Terminar la fiesta", Icons.Filled.Stop, primary = false, modifier = Modifier.fillMaxWidth()) { scope.launch { FiestaHost.end(); onClose() } }
                }
                Spacer(Modifier.width(48.dp))
                // Derecha: la canción, la letra y lo que sigue.
                Column(Modifier.weight(1f).fillMaxHeight()) {
                    if (id == null) {
                        Spacer(Modifier.weight(1f))
                        Text("Esperando canciones…", fontSize = 40.sp, fontWeight = FontWeight.ExtraBold, color = Color.White)
                        Text("Pidan la primera desde el celular.", fontSize = 20.sp, color = CR.Texto2)
                        Spacer(Modifier.weight(1f))
                    } else {
                        Text(title, fontSize = 24.sp, fontWeight = FontWeight.Bold, color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(listOfNotNull(song?.artistName(), s.addedBy[s.index.toString()]?.let { "pidió $it" }, trackKind()).joinToString(" · "),
                            fontSize = 16.sp, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Box(Modifier.weight(1f).fillMaxWidth()) {
                            val l = lyrics
                            when {
                                l != null && l.synced.isNotEmpty() -> key(id) { Karaoke(l, position) }
                                l != null && !l.plain.isNullOrBlank() -> Text(l.plain, fontSize = 24.sp, lineHeight = 33.sp, fontWeight = FontWeight.Bold,
                                    color = Color.White.copy(alpha = 0.85f), modifier = Modifier.padding(top = 20.dp))
                                loading -> Text("Buscando la letra…", fontSize = 20.sp, color = CR.Texto2, modifier = Modifier.align(Alignment.CenterStart))
                                else -> Text("Esta canción no tiene letra.", fontSize = 20.sp, color = CR.Texto2, modifier = Modifier.align(Alignment.CenterStart))
                            }
                        }
                        val next = s.queue.drop(s.index + 1).take(3).mapNotNull { library.byId(it)?.title }
                        Text(if (next.isEmpty()) "No hay más canciones en la fila. ¡Pidan una!" else "Sigue: " + next.joinToString(" · "),
                            fontSize = 15.sp, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }
            Reactions(s, Modifier.align(Alignment.TopEnd).padding(28.dp))
        }
    }
}

private fun trackKind(): String? {
    if (FiestaHost.instrumental) return "pista sin voz"
    val k = FiestaHost.karaoke ?: return null
    return when {
        !k.available -> "con voz (falta instalar el karaoke en el servidor)"
        k.state == "error" -> "con voz (no se pudo quitar)"
        else -> "con voz: la pista sin voz se está preparando" + (k.progress?.let { " (${(it * 100).toInt()} %)" } ?: "")
    }
}

/** Quién canta, por dónde llega la voz y cuánto tarda en salir por el parlante. */
@Composable
private fun Singer(s: FiestaState?) {
    val h = FiestaHost
    val out = h.speaker?.let { "Parlante: $it" } ?: "Sonido: tele o cable"
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(s?.singer?.let { "🎤 $it" } ?: "Nadie está cantando", fontSize = 19.sp, fontWeight = FontWeight.Bold, color = if (s?.singer != null) CR.Dorado else CR.Texto2)
        Text(out, fontSize = 14.sp, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        val lag = h.lagMs
        when {
            h.measuring -> Text("Van a sonar unos tonos. Silencio y el celular cerca del parlante.", fontSize = 14.sp, color = CR.Dorado)
            s?.singer == null -> {}
            lag == null -> Text("La voz llega por el servidor (con retraso).", fontSize = 14.sp, color = CR.Texto2)
            h.measured -> Text("La voz tarda $lag ms. Con audífonos en el celular sale a tiempo.", fontSize = 14.sp, lineHeight = 18.sp, color = CR.Texto2)
            else -> Text("Mida una vez el retraso con este parlante para que la voz y la letra queden a tiempo.", fontSize = 14.sp, lineHeight = 18.sp, color = CR.Dorado)
        }
        h.measureError?.let { Text(it, fontSize = 14.sp, lineHeight = 18.sp, color = CR.Rojo) }
    }
}

@Composable
private fun Level(label: String, value: String, less: () -> Unit, more: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.width(60.dp), fontSize = 16.sp, color = Color.White.copy(alpha = 0.85f))
        RoundControl(Icons.Filled.Remove, "$label: menos", 38.dp, onClick = less)
        Text(value, Modifier.width(92.dp), fontSize = 16.sp, color = Color.White, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        RoundControl(Icons.Filled.Add, "$label: más", 38.dp, onClick = more)
    }
}

/** Los emojis que mandan desde los celulares, unos segundos arriba a la derecha. */
@Composable
private fun Reactions(s: FiestaState?, modifier: Modifier) {
    var last by remember { mutableIntStateOf(s?.reactions?.maxOfOrNull { it.n } ?: 0) }
    val show = remember { mutableStateListOf<FiestaReaction>() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(s?.reactions) {
        s?.reactions.orEmpty().filter { it.n > last }.forEach { r ->
            last = r.n
            show += r
            scope.launch { delay(4000); show.remove(r) }
        }
    }
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        show.takeLast(5).forEach { r ->
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(r.emoji, fontSize = 40.sp)
                Text(r.by ?: "", fontSize = 13.sp, color = Color.White)
            }
        }
    }
}
