package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.media3.common.C
import androidx.media3.common.Player
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.delay

/**
 * Pantalla "Reproduciendo" de música: carátula grande, título, artista en rojo,
 * barra de tiempo y controles grandes. Se maneja con el dedo o con el control remoto.
 */
@Composable
fun NowPlaying(player: Player, api: Api, onClose: () -> Unit) {
    var tick by remember { mutableIntStateOf(0) }
    DisposableEffect(player) {
        val l = object : Player.Listener { override fun onEvents(p: Player, e: Player.Events) { tick++ } }
        player.addListener(l)
        onDispose { player.removeListener(l) }
    }
    var position by remember { mutableLongStateOf(0L) }
    LaunchedEffect(player) { while (true) { position = player.currentPosition; delay(500) } }

    // "tick" cambia con cada evento del reproductor; así la pantalla se actualiza.
    val id = remember(tick) { player.currentMediaItem?.mediaId }
    val title = remember(tick) { player.mediaMetadata.title?.toString() ?: "" }
    val artist = remember(tick) { player.mediaMetadata.artist?.toString() ?: "" }
    val duration = remember(tick) { player.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L }
    val playing = remember(tick) { player.isPlaying }
    val shuffle = remember(tick) { player.shuffleModeEnabled }
    val repeat = remember(tick) { player.repeatMode }
    val atmos = remember(tick) { player.mediaMetadata.extras?.getBoolean("atmos") == true }
    // Radio: el nombre de la emisora queda arriba y la canción que suena (si la emisora la manda) abajo.
    val radio = remember(tick) { player.isRadio() }
    val station = remember(tick) { player.currentMediaItem?.mediaMetadata }
    val radioLine = remember(tick) { if (radio) liveLine(player.mediaMetadata, station) else null }
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val passthrough = remember { cr.ticovibes.app.AudioSupport.atmosPassthrough(ctx) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }

    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(colorFor(title).copy(alpha = 0.55f), CR.AzulNoche, CR.AzulNoche)))) {
        IconButton(onClick = onClose, modifier = Modifier.padding(8.dp)) { Icon(Icons.Filled.KeyboardArrowDown, "Cerrar") }

        BoxWithConstraints(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            val wide = maxWidth > maxHeight
            val artBig = minOf(if (wide) maxHeight * 0.85f else maxWidth * 0.85f, 420.dp)
            val art: @Composable (Dp) -> Unit = { size ->
                if (radio) StationLogo(station?.title?.toString() ?: "", station?.extras?.getString("logo"), api,
                    Modifier.size(size).clip(RoundedCornerShape(10.dp)))
                else Poster(title, id?.let { "${api.baseUrl}/art/$it" }, api,
                    Modifier.size(size).clip(RoundedCornerShape(10.dp)), Icons.Filled.MusicNote)
            }
            val controls: @Composable () -> Unit = {
                Column(Modifier.widthIn(max = 520.dp).fillMaxWidth()) {
                    Text(if (radio) station?.title?.toString() ?: title else title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(if (radio) radioLine ?: "" else artist, style = MaterialTheme.typography.titleMedium, color = CR.Rojo, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (atmos) {
                        Spacer(Modifier.height(6.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            AtmosBadge()
                            Spacer(Modifier.width(8.dp))
                            Text(if (passthrough) "Enviando Atmos a tu barra de sonido o TV" else "Sin equipo Atmos conectado: se oye en estéreo",
                                style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                        }
                    }
                    Spacer(Modifier.height(14.dp))
                    if (radio) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 14.dp)) {
                            Box(Modifier.size(10.dp).clip(CircleShape).background(CR.Rojo))
                            Spacer(Modifier.width(8.dp))
                            Text(if (playing) "EN VIVO" else "EN PAUSA", fontWeight = FontWeight.Bold, color = CR.Texto2)
                        }
                    } else {
                    Slider(
                        value = if (duration > 0) (position.toFloat() / duration).coerceIn(0f, 1f) else 0f,
                        onValueChange = { if (duration > 0) { position = (it * duration).toLong(); player.seekTo(position) } },
                        colors = SliderDefaults.colors(thumbColor = CR.Blanco, activeTrackColor = CR.Blanco, inactiveTrackColor = CR.Texto2.copy(alpha = 0.35f)),
                    )
                    Row(Modifier.fillMaxWidth()) {
                        Text(formatTime(position), style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                        Spacer(Modifier.weight(1f))
                        Text(if (duration > 0) "-" + formatTime(duration - position) else "", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                    }
                    }
                    Spacer(Modifier.height(10.dp))
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                        if (!radio) ControlButton(Icons.Filled.Shuffle, "Aleatorio", 26.dp, active = shuffle) {
                            player.shuffleModeEnabled = !player.shuffleModeEnabled
                        }
                        ControlButton(Icons.Filled.SkipPrevious, "Anterior", 40.dp) { player.seekToPrevious() }
                        ControlButton(if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow, if (playing) "Pausa" else "Reproducir", 56.dp,
                            modifier = Modifier.focusRequester(focus)) { if (playing) player.pause() else player.play() }
                        ControlButton(Icons.Filled.SkipNext, "Siguiente", 40.dp) { player.seekToNext() }
                        if (!radio) ControlButton(if (repeat == Player.REPEAT_MODE_ONE) Icons.Filled.RepeatOne else Icons.Filled.Repeat, "Repetir", 26.dp,
                            active = repeat != Player.REPEAT_MODE_OFF) {
                            player.repeatMode = when (player.repeatMode) {
                                Player.REPEAT_MODE_OFF -> Player.REPEAT_MODE_ALL
                                Player.REPEAT_MODE_ALL -> Player.REPEAT_MODE_ONE
                                else -> Player.REPEAT_MODE_OFF
                            }
                        }
                    }
                }
            }
            if (wide) Row(verticalAlignment = Alignment.CenterVertically) {
                art(artBig)
                Spacer(Modifier.width(40.dp))
                Box(Modifier.weight(1f)) { controls() }
            } else Column(horizontalAlignment = Alignment.CenterHorizontally) {
                art(artBig)
                Spacer(Modifier.height(28.dp))
                controls()
            }
        }
    }
}

/** Lo que suena en la emisora (título ICY que manda la señal), o sus géneros si no manda nada. */
fun liveLine(now: androidx.media3.common.MediaMetadata, station: androidx.media3.common.MediaMetadata?): String? {
    val name = station?.title?.toString()
    val tagline = station?.artist?.toString()
    val t = now.title?.toString()?.takeIf { it.isNotBlank() && it != name }
    val a = now.artist?.toString()?.takeIf { it.isNotBlank() && it != tagline }
    return when {
        t != null && a != null -> "$a — $t"
        t != null -> t
        else -> tagline
    }
}

@Composable
private fun ControlButton(icon: ImageVector, label: String, size: Dp, active: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(modifier.tvFocusable(CircleShape, grow = 1.12f, onClick = onClick).padding(8.dp), Alignment.Center) {
        Icon(icon, label, Modifier.size(size), tint = if (active) CR.Blanco else CR.Texto2.copy(alpha = 0.6f))
    }
}
