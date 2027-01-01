package cr.ticovibes.app.ui

import android.os.SystemClock

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.QueueMusic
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.media3.common.C
import androidx.media3.common.Player
import cr.ticovibes.app.KaraokeMode
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.delay

/**
 * "Reproduciendo" en la tele: carátula y controles a la izquierda, letra tipo karaoke a la derecha.
 * La línea que suena se ilumina palabra por palabra; las demás quedan tenues. Se maneja con el control.
 */
@Composable
fun TvNowPlaying(player: Player, api: Api, onClose: () -> Unit) {
    var tick by remember { mutableIntStateOf(0) }
    DisposableEffect(player) {
        val l = object : Player.Listener { override fun onEvents(p: Player, e: Player.Events) { tick++ } }
        player.addListener(l)
        onDispose { player.removeListener(l) }
    }
    // Cada 80 ms: así el relleno de las palabras se ve suave.
    var position by remember { mutableLongStateOf(0L) }
    // En Fire TV la posición del reproductor (MediaController) solo cambia cuando llega un aviso del servicio,
    // cada ~1 s; sin esto la línea se llenaba de golpe. Entre avisos se calcula con el reloj mientras suena.
    LaunchedEffect(player) {
        var raw = -1L; var rawAt = 0L
        while (true) {
            val now = SystemClock.elapsedRealtime()
            val p = player.currentPosition
            if (p != raw) { raw = p; rawAt = now }
            val est = if (player.isPlaying) raw + ((now - rawAt) * player.playbackParameters.speed).toLong() else raw
            // Si el aviso nuevo llega un poquito atrás de lo calculado, no se devuelve (se vería un parpadeo).
            position = if (player.isPlaying && est < position && position - est < 400) position else est
            delay(40)
        }
    }

    val id = remember(tick) { player.currentMediaItem?.mediaId }
    val title = remember(tick) { player.mediaMetadata.title?.toString() ?: "" }
    val artist = remember(tick) { player.mediaMetadata.artist?.toString() ?: "" }
    val album = remember(tick) { player.mediaMetadata.albumTitle?.toString() }
    val duration = remember(tick) { player.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L }
    val playing = remember(tick) { player.isPlaying }
    val radio = remember(tick) { player.isRadio() }
    val station = remember(tick) { player.currentMediaItem?.mediaMetadata }
    val radioLine = remember(tick) { if (radio) liveLine(player.mediaMetadata, station) else null }

    // La letra se pide al servidor por canción (él la busca en la carpeta o en LRCLIB).
    var lyrics by remember { mutableStateOf<Api.Lyrics?>(null) }
    var loading by remember { mutableStateOf(false) }
    LaunchedEffect(id, radio) {
        lyrics = null
        if (id == null || radio) return@LaunchedEffect
        loading = true
        lyrics = runCatching { api.lyrics(id) }.getOrNull()
        loading = false
    }
    var showLyrics by remember { mutableStateOf(true) }
    var showQueue by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }

    val hasLyrics = lyrics?.let { it.synced.isNotEmpty() || !it.plain.isNullOrBlank() } == true
    val side = !radio && (showQueue || (showLyrics && (hasLyrics || loading)))
    val art = if (radio) null else id?.let { "${api.baseUrl}/art/$it" }

    var showSound by remember { mutableStateOf(false) }
    if (showSound) SoundDialog { showSound = false }
    Box(Modifier.fillMaxSize().background(CR.AzulNoche)) {
        // Fondo: la carátula grande y muy tenue, con los colores de la canción (como Apple Music).
        if (art != null) Poster(title, art, api, Modifier.fillMaxSize().alpha(0.28f), Icons.Filled.MusicNote)
        Box(Modifier.fillMaxSize().background(Brush.linearGradient(listOf(colorFor(title).copy(alpha = 0.55f), Color.Black.copy(alpha = 0.75f)))))

        Row(Modifier.fillMaxSize().padding(horizontal = 56.dp, vertical = 32.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = if (side) Arrangement.Start else Arrangement.Center) {
            Column(Modifier.width(if (side) 330.dp else 400.dp)) {
                val cover = Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(12.dp))
                if (radio) StationLogo(station?.title?.toString() ?: "", station?.extras?.getString("logo"), api, cover)
                else Poster(title, art, api, cover, Icons.Filled.MusicNote)
                Spacer(Modifier.height(18.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(if (radio) station?.title?.toString() ?: title else title, fontSize = 24.sp, fontWeight = FontWeight.Bold,
                            maxLines = 1, overflow = TextOverflow.Ellipsis, color = Color.White)
                        Text(if (radio) radioLine ?: "" else listOfNotNull(artist.ifBlank { null }, album).joinToString(" — "),
                            fontSize = 17.sp, color = Color.White.copy(alpha = 0.72f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (!radio && id != null) NowPlayingLibraryButtons(id, title, api)
                }
                Spacer(Modifier.height(12.dp))
                if (radio) {
                    Text(if (playing) "● EN VIVO" else "EN PAUSA", fontWeight = FontWeight.Bold, color = Color.White.copy(alpha = 0.8f))
                } else {
                    LinearProgressIndicator(
                        progress = { if (duration > 0) (position.toFloat() / duration).coerceIn(0f, 1f) else 0f },
                        color = Color.White, trackColor = Color.White.copy(alpha = 0.25f),
                        modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)),
                    )
                    Spacer(Modifier.height(4.dp))
                    Row(Modifier.fillMaxWidth()) {
                        Text(formatTime(position), fontSize = 13.sp, color = Color.White.copy(alpha = 0.6f))
                        Spacer(Modifier.weight(1f))
                        Text(if (duration > 0) "-" + formatTime(duration - position) else "", fontSize = 13.sp, color = Color.White.copy(alpha = 0.6f))
                    }
                }
                Spacer(Modifier.height(14.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                    if (!radio) RoundControl(Icons.Filled.FormatQuote, "Letra", 50.dp, on = showLyrics && !showQueue) {
                        if (showQueue) { showQueue = false; showLyrics = true } else showLyrics = !showLyrics
                    }
                    RoundControl(Icons.Filled.SkipPrevious, "Anterior", 50.dp) { player.seekToPrevious() }
                    RoundControl(if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow, if (playing) "Pausa" else "Reproducir", 64.dp,
                        main = true, modifier = Modifier.focusRequester(focus)) { if (playing) player.pause() else player.play() }
                    RoundControl(Icons.Filled.SkipNext, "Siguiente", 50.dp) { player.seekToNext() }
                    if (!radio) RoundControl(Icons.AutoMirrored.Filled.QueueMusic, "A continuación", 50.dp, on = showQueue) { showQueue = !showQueue }
                    // Karaoke: micrófono para bajar la voz (solo si el servidor lo tiene instalado).
                    if (!radio && KaraokeMode.available == true) RoundControl(Icons.Filled.Mic, if (KaraokeMode.on) "Apagar karaoke" else "Cantar",
                        50.dp, on = KaraokeMode.on) { KaraokeMode.turn(!KaraokeMode.on); if (KaraokeMode.on) { showQueue = false; showLyrics = true } }
                }
                if (!radio && id != null) {
                    LaunchedEffect(id) { KaraokeMode.check(api, id) }
                    if (KaraokeMode.on) TvVoiceLevel(id)
                }
            }
            if (side) {
                Spacer(Modifier.width(64.dp))
                Box(Modifier.weight(1f).fillMaxHeight()) {
                    val l = lyrics
                    when {
                        showQueue -> QueueList(player, api, tick, Modifier.fillMaxSize())
                        l != null && l.synced.isNotEmpty() -> Karaoke(l, position)
                        l != null && !l.plain.isNullOrBlank() -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(vertical = 24.dp)) {
                            Text(l.plain, fontSize = 30.sp, lineHeight = 40.sp, fontWeight = FontWeight.Bold, color = Color.White.copy(alpha = 0.85f))
                            Text("Letra sin tiempos · ${l.source ?: ""}", fontSize = 13.sp, color = Color.White.copy(alpha = 0.5f), modifier = Modifier.padding(top = 12.dp))
                        }
                        loading -> Text("Buscando la letra…", fontSize = 20.sp, color = Color.White.copy(alpha = 0.6f), modifier = Modifier.align(Alignment.CenterStart))
                    }
                }
            }
        }
        // Arriba a la derecha, como en el celular: temporizador para dormir, Escuchar juntos y Sonido.
        Row(Modifier.align(Alignment.TopEnd).padding(top = 18.dp, end = 32.dp), verticalAlignment = Alignment.CenterVertically) {
            SleepTimerButton(radio)
            if (!radio) {
                Spacer(Modifier.width(8.dp))
                JamButton()
                Spacer(Modifier.width(8.dp))
                Box(Modifier.size(48.dp).tvFocusable(CircleShape, grow = 1.12f) { showSound = true }, Alignment.Center) {
                    Icon(Icons.Filled.Tune, "Sonido", Modifier.size(26.dp), tint = CR.Texto2)
                }
            }
        }
    }
}

/** Con el micrófono prendido: la voz del cantante con − y + (el control remoto no tiene barrita), o cuánto falta. */
@Composable
private fun TvVoiceLevel(id: String) {
    Spacer(Modifier.height(14.dp))
    if (!KaraokeMode.singing) { KaraokeStatusText(KaraokeMode.status[id], Modifier.fillMaxWidth(), big = true); return }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("Voz", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Color.White.copy(alpha = 0.8f))
        Spacer(Modifier.width(12.dp))
        RoundControl(Icons.Filled.Remove, "Bajar la voz", 40.dp) { KaraokeMode.setVoice(KaraokeMode.voiceLevel - 0.1f) }
        Spacer(Modifier.width(10.dp))
        LinearProgressIndicator(progress = { KaraokeMode.voiceLevel }, color = Color.White, trackColor = Color.White.copy(alpha = 0.25f),
            modifier = Modifier.weight(1f).height(6.dp).clip(RoundedCornerShape(3.dp)))
        Spacer(Modifier.width(10.dp))
        RoundControl(Icons.Filled.Add, "Subir la voz", 40.dp) { KaraokeMode.setVoice(KaraokeMode.voiceLevel + 0.1f) }
    }
}

/** La letra que se desplaza sola: la línea que suena arriba, iluminada palabra por palabra. */
@Composable
internal fun Karaoke(l: Api.Lyrics, position: Long) {
    val lines = l.synced
    val cur = remember(lines, position / 50) { (lines.indexOfLast { it.t <= position }).coerceAtLeast(0) }
    val state = rememberLazyListState()
    LaunchedEffect(cur) { runCatching { state.animateScrollToItem((cur - 1).coerceAtLeast(0)) } }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(state = state, modifier = Modifier.weight(1f), contentPadding = PaddingValues(top = 40.dp, bottom = 400.dp), userScrollEnabled = false) {
            itemsIndexed(lines, key = { i, x -> "$i:${x.t}" }) { i, line ->
                val text = line.text.ifBlank { "♪" }
                val dim = Color.White.copy(alpha = if (i < cur) 0.45f else 0.3f)
                if (i == cur) {
                    val k = filledChars(line, lines.getOrNull(i + 1)?.t, position)
                    Text(buildAnnotatedString {
                        withStyle(SpanStyle(color = Color.White)) { append(text.take(k)) }
                        withStyle(SpanStyle(color = Color.White.copy(alpha = 0.38f))) { append(text.drop(k)) }
                    }, fontSize = 44.sp, lineHeight = 52.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.padding(bottom = 26.dp))
                } else {
                    Text(text, fontSize = 44.sp, lineHeight = 52.sp, fontWeight = FontWeight.ExtraBold, color = dim, modifier = Modifier.padding(bottom = 26.dp))
                }
            }
        }
        Text("Letra sincronizada · ${l.source ?: ""}", fontSize = 13.sp, color = Color.White.copy(alpha = 0.5f))
    }
}

/**
 * Cuántas letras de la línea ya se iluminaron. Si el .lrc trae el tiempo de cada palabra, se usa;
 * si no, el tiempo de la línea se reparte entre sus letras (sin pasar de un ritmo de canto normal).
 */
internal fun filledChars(line: Api.LyricLine, nextT: Long?, pos: Long): Int {
    val text = line.text
    if (text.isEmpty()) return 0
    val words = line.words
    if (!words.isNullOrEmpty()) {
        var start = 0
        words.forEachIndexed { i, (t, w) ->
            val at = text.indexOf(w, start).takeIf { it >= 0 } ?: start
            val end = at + w.length
            val wEnd = words.getOrNull(i + 1)?.first ?: nextT ?: (t + 600)
            if (pos < t) return start.coerceAtMost(text.length)
            if (pos < wEnd) return (at + ((pos - t).toFloat() / (wEnd - t).coerceAtLeast(1) * w.length).toInt()).coerceIn(at, end)
            start = end
        }
        return text.length
    }
    val span = ((nextT ?: (line.t + 4000)) - line.t).coerceAtLeast(1)
    val sing = minOf(span * 0.9f, text.length * 110f + 600f)
    val f = ((pos - line.t) / sing).coerceIn(0f, 1f)
    return (f * text.length).toInt()
}

@Composable
internal fun RoundControl(icon: ImageVector, label: String, size: Dp, on: Boolean = false, main: Boolean = false,
                         modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(
        modifier.size(size).tvFocusable(CircleShape, grow = 1.1f, onClick = onClick)
            .background(if (main) Color.White else if (on) Color.White.copy(alpha = 0.4f) else Color.White.copy(alpha = 0.12f), CircleShape),
        Alignment.Center,
    ) {
        Icon(icon, label, Modifier.size(size * 0.45f), tint = if (main) Color.Black else Color.White)
    }
}
