package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.automirrored.filled.*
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
import android.widget.Toast
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import cr.ticovibes.app.Downloads
import cr.ticovibes.app.MyMusic
import cr.ticovibes.app.RemoteControl
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Pantalla "Reproduciendo" de música: carátula grande, título, artista en rojo,
 * barra de tiempo y controles grandes. Se maneja con el dedo o con el control remoto.
 */
@Composable
fun NowPlaying(player: Player, api: Api, onClose: () -> Unit) {
    // En la tele: letra tipo karaoke al lado de la carátula (como Apple Music en Apple TV).
    if (Device.isTv) { TvNowPlaying(player, api, onClose); return }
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
    // Podcast o audiolibro: sin letra ni cola; atrás 15 s / adelante 30 s y velocidad.
    val listen = remember(tick) { cr.ticovibes.app.Listen.isListen(player.currentMediaItem) }
    val listenArt = remember(tick) { player.mediaMetadata.artworkUri?.toString() }
    val station = remember(tick) { player.currentMediaItem?.mediaMetadata }
    val radioLine = remember(tick) { if (radio) liveLine(player.mediaMetadata, station) else null }
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val passthrough = remember { cr.ticovibes.app.AudioSupport.atmosPassthrough(ctx) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    // "A continuación": la lista de lo que sigue reemplaza la carátula (como en el iPhone).
    var showQueue by remember { mutableStateOf(false) }
    // Letra a pantalla completa (como Apple Music en el iPhone). Queda abierta para las canciones que siguen.
    val sp = remember { ctx.getSharedPreferences("ticovibes", android.content.Context.MODE_PRIVATE) }
    var showLyrics by remember { mutableStateOf(sp.getBoolean("showLyrics", false)) }
    fun setLyrics(on: Boolean) {
        showLyrics = on; sp.edit().putBoolean("showLyrics", on).apply()
        if (!on) cr.ticovibes.app.KaraokeMode.turn(false) // al cerrar la letra se apaga el karaoke
    }
    val lyricsMode = showLyrics && !showQueue && !radio && !listen && id != null
    // La letra se pide apenas cambia la canción: así el botón ya sabe si hay o no.
    LaunchedEffect(id, radio) { if (id != null && !radio && !listen) LyricsCache.load(api, id) }
    val lyricsMissing = id == null || LyricsCache.missing(id)
    var showSound by remember { mutableStateOf(false) }

    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(colorFor(title).copy(alpha = 0.55f), CR.AzulNoche, CR.AzulNoche)))) {
        IconButton(onClick = onClose, modifier = Modifier.padding(8.dp)) { Icon(Icons.Filled.KeyboardArrowDown, "Cerrar") }

        BoxWithConstraints(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            val wide = maxWidth > maxHeight
            val artBig = minOf(if (wide) maxHeight * 0.85f else maxWidth * 0.85f, 420.dp)
            val art: @Composable (Dp) -> Unit = { size ->
                if (listen) Poster(title, listenArt, api, Modifier.size(size).clip(RoundedCornerShape(10.dp)), Icons.Filled.Mic)
                else if (showQueue && !radio) QueueList(player, api, tick, Modifier.size(size))
                else if (radio) StationLogo(station?.title?.toString() ?: "", station?.extras?.getString("logo"), api,
                    Modifier.size(size).clip(RoundedCornerShape(10.dp)))
                else Poster(title, id?.let { "${api.baseUrl}/art/$it" }, api,
                    Modifier.size(size).clip(RoundedCornerShape(10.dp)), Icons.Filled.MusicNote)
            }
            val controls: @Composable (Boolean) -> Unit = { withTitle ->
                Column(Modifier.widthIn(max = 520.dp).fillMaxWidth()) {
                    if (withTitle) Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(if (radio) station?.title?.toString() ?: title else title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(if (radio) radioLine ?: "" else artist, style = MaterialTheme.typography.titleMedium, color = CR.Rojo, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        // (+) agrega la canción a Mi biblioteca, (−) la quita; ya agregada, se puede descargar. No con la radio.
                        if (!radio && !listen && id != null) NowPlayingLibraryButtons(id, title, api)
                    }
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
                        if (listen) ControlButton(Icons.Filled.Replay, "Atrás 15 segundos", 30.dp) { player.seekTo((player.currentPosition - 15_000).coerceAtLeast(0)) }
                        if (!radio && !listen) ControlButton(Icons.Filled.Shuffle, "Aleatorio", 26.dp, active = shuffle) {
                            player.shuffleModeEnabled = !player.shuffleModeEnabled
                        }
                        ControlButton(Icons.Filled.SkipPrevious, "Anterior", 40.dp) { player.seekToPrevious() }
                        ControlButton(if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow, if (playing) "Pausa" else "Reproducir", 56.dp,
                            modifier = Modifier.focusRequester(focus)) { if (playing) player.pause() else player.play() }
                        ControlButton(Icons.Filled.SkipNext, "Siguiente", 40.dp) { player.seekToNext() }
                        if (listen) ControlButton(Icons.Filled.Forward30, "Adelante 30 segundos", 30.dp) { player.seekTo(player.currentPosition + 30_000) }
                        if (!radio && !listen) ControlButton(if (repeat == Player.REPEAT_MODE_ONE) Icons.Filled.RepeatOne else Icons.Filled.Repeat, "Repetir", 26.dp,
                            active = repeat != Player.REPEAT_MODE_OFF) {
                            player.repeatMode = when (player.repeatMode) {
                                Player.REPEAT_MODE_OFF -> Player.REPEAT_MODE_ALL
                                Player.REPEAT_MODE_ALL -> Player.REPEAT_MODE_ONE
                                else -> Player.REPEAT_MODE_OFF
                            }
                        }
                    }
                    // Abajo, como en el iPhone: Letra a la izquierda y A continuación a la derecha.
                    if (listen) Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.Center) {
                        // Velocidad: cada toque pasa a la siguiente (0,75× … 2×) y se guarda para el usuario.
                        val sp = cr.ticovibes.app.Listen.speed
                        TextButton({
                            val all = cr.ticovibes.app.Listen.speeds
                            cr.ticovibes.app.Listen.setSpeed(ctx, all[(all.indexOf(sp) + 1).mod(all.size)])
                        }) { Text("Velocidad " + (if (sp % 1f == 0f) sp.toInt().toString() else sp.toString()) + "×", color = CR.Blanco, fontWeight = FontWeight.Bold) }
                    }
                    if (!radio && !listen) Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        ControlButton(Icons.Filled.FormatQuote, "Letra", 26.dp, active = lyricsMode || !lyricsMissing,
                            on = lyricsMode) { setLyrics(!lyricsMode); if (showLyrics) showQueue = false }
                        Spacer(Modifier.weight(1f))
                        ControlButton(Icons.AutoMirrored.Filled.QueueMusic, "A continuación", 26.dp, active = true, on = showQueue) {
                            showQueue = !showQueue
                            if (showQueue) setLyrics(false)
                        }
                    }
                }
            }
            if (lyricsMode && id != null) Column(Modifier.widthIn(max = 620.dp).fillMaxSize().padding(top = 32.dp)) {
                // Arriba la carátula chiquita con el nombre; la letra ocupa el resto de la pantalla.
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Poster(title, "${api.baseUrl}/art/$id", api, Modifier.size(56.dp).clip(RoundedCornerShape(6.dp)), Icons.Filled.MusicNote)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(artist, style = MaterialTheme.typography.bodyMedium, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    NowPlayingLibraryButtons(id, title, api)
                }
                // Aviso de la traducción o la pronunciación; se prenden en el menú de los tres puntitos.
                LyricsExtrasNote(api, id)
                PhoneLyrics(player, api, id, Modifier.weight(1f).fillMaxWidth())
                // Micrófono: bajar la voz para cantar encima (si el servidor tiene el karaoke instalado).
                PhoneKaraokeBar(api, id)
                controls(false)
            } else if (wide) Row(verticalAlignment = Alignment.CenterVertically) {
                art(artBig)
                Spacer(Modifier.width(40.dp))
                Box(Modifier.weight(1f)) { controls(true) }
            } else Column(horizontalAlignment = Alignment.CenterHorizontally) {
                art(artBig)
                Spacer(Modifier.height(28.dp))
                controls(true)
            }
        }
        // Arriba a la derecha (como en el iPhone): temporizador para dormir y Sonido.
        Row(Modifier.align(Alignment.TopEnd).padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            SleepTimerButton(radio)
            // Calificar, posponer o excluir la canción; en libros y podcasts, un marcador con nota.
            if (!radio) NowPlayingMore(player, api, id, listen, lyricsMode)
            if (!radio && !listen) JamButton()
            if (!radio && !listen) AparatosButton()
            if (!radio && !listen && !Device.isTv) CastButton()
            if (!radio && !listen) Box(Modifier.size(48.dp).tvFocusable(CircleShape, grow = 1.12f) { showSound = true }, Alignment.Center) {
                Icon(Icons.Filled.Tune, "Sonido", Modifier.size(26.dp), tint = CR.Texto2)
            }
        }
    }
    if (showSound) SoundDialog { showSound = false }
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
private fun ControlButton(icon: ImageVector, label: String, size: Dp, active: Boolean = true, on: Boolean = false,
                          modifier: Modifier = Modifier, onClick: () -> Unit) {
    // on = encendido (Letra o A continuación abiertas): se pinta con el color del tema, como en el iPhone.
    Box(modifier.tvFocusable(CircleShape, grow = 1.12f, onClick = onClick).padding(8.dp), Alignment.Center) {
        Icon(icon, label, Modifier.size(size), tint = if (on) CR.Rojo else if (active) CR.Blanco else CR.Texto2.copy(alpha = 0.6f))
    }
}

/** "A continuación": las canciones que siguen en la fila; tocar una salta a ella. */
@Composable
internal fun QueueList(player: Player, api: Api, tick: Int, modifier: Modifier) {
    // El orden real de la fila (respeta el Aleatorio del reproductor).
    val upcoming = remember(tick) {
        val tl = player.currentTimeline
        val out = mutableListOf<Int>()
        var i = player.currentMediaItemIndex
        while (!tl.isEmpty && out.size < 100) {
            i = tl.getNextWindowIndex(i, Player.REPEAT_MODE_OFF, player.shuffleModeEnabled)
            if (i == C.INDEX_UNSET) break
            out += i
        }
        out.map { it to player.getMediaItemAt(it) }
    }
    Column(modifier) {
        Text("A continuación", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        if (upcoming.isEmpty()) Text("No hay más canciones en la fila.", color = CR.Texto2)
        LazyColumn {
            items(upcoming, key = { (i, m) -> "$i:${m.mediaId}" }) { (i, m) ->
                if (m.mediaId == cr.ticovibes.app.Autoplay.startId) Row(Modifier.padding(top = 14.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Filled.AllInclusive, null, tint = CR.Texto2)
                    Spacer(Modifier.width(6.dp))
                    Text("Autoplay · música parecida", fontWeight = FontWeight.Bold)
                }
                Row(
                    Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { player.seekTo(i, 0L); player.play() }
                        .padding(vertical = 6.dp, horizontal = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val t = m.mediaMetadata.title?.toString() ?: ""
                    Poster(t, "${api.baseUrl}/art/${m.mediaId}", api, Modifier.size(44.dp).clip(RoundedCornerShape(4.dp)), Icons.Filled.MusicNote)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(t, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(m.mediaMetadata.artist?.toString() ?: "", style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
                    }
                }
            }
        }
    }
}

/**
 * Botones de "Reproduciendo" (iguales al iPhone): (+) agrega la canción a Mi biblioteca y ya agregada pasa a (−),
 * que la quita (pide confirmar; si estaba descargada también borra la descarga). Una vez agregada aparece Descargar,
 * con su avance (tocarlo detiene la descarga) y la marca de descargada al terminar. En la tele no se descarga.
 */
@Composable
internal fun NowPlayingLibraryButtons(id: String, title: String, api: Api) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var askRemove by remember { mutableStateOf(false) }
    // Si "Reproduciendo" se abrió desde la notificación con la app cerrada, se trae la lista del servidor.
    LaunchedEffect(api) {
        if (!MyMusic.loaded) runCatching { MyMusic.songs = api.myMusic(); MyMusic.loaded = true }
    }
    val inMine = id in MyMusic.songs
    val d = Downloads.list.firstOrNull { it.id == id }
    val item = remember(id) { RemoteControl.library?.byId(id) ?: d?.let { cr.ticovibes.app.data.MediaItem.fromJson(it.item) } }

    fun change(add: Boolean) {
        busy = true
        scope.launch {
            runCatching { api.changeMyMusic(if (add) listOf(id) else emptyList(), if (add) emptyList() else listOf(id)) }
                .onSuccess {
                    MyMusic.songs = it
                    if (add) Toast.makeText(ctx, "Agregado a su biblioteca", Toast.LENGTH_SHORT).show()
                }
                .onFailure { Toast.makeText(ctx, "No se pudo cambiar su biblioteca", Toast.LENGTH_SHORT).show() }
            busy = false
        }
    }

    Row(verticalAlignment = Alignment.CenterVertically) {
        if (inMine && !Device.isTv && item != null) {
            when {
                d == null || d.state == "error" -> RoundIcon(Icons.Filled.Download, "Descargar", CR.Blanco) {
                    Downloads.enqueue(ctx, item, "audio")
                }
                d.isDone -> Box(Modifier.size(44.dp), Alignment.Center) {
                    Icon(Icons.Filled.DownloadDone, "Descargada", Modifier.size(28.dp), tint = CR.Verde)
                }
                else -> Box(Modifier.size(44.dp).tvFocusable(CircleShape) { Downloads.delete(id) }, Alignment.Center) {
                    if (d.state == "downloading" && d.progress > 0f)
                        CircularProgressIndicator(progress = { d.progress }, modifier = Modifier.size(26.dp), color = CR.Blanco, strokeWidth = 3.dp)
                    else CircularProgressIndicator(Modifier.size(26.dp), color = CR.Blanco, strokeWidth = 3.dp)
                }
            }
            Spacer(Modifier.width(4.dp))
        }
        RoundIcon(if (inMine) Icons.Filled.RemoveCircleOutline else Icons.Filled.AddCircle,
            if (inMine) "Quitar de mi biblioteca" else "Agregar a mi biblioteca",
            if (inMine) CR.Texto2 else CR.Rojo, enabled = !busy) {
            if (inMine) askRemove = true else change(add = true)
        }
    }

    if (askRemove) AlertDialog(
        onDismissRequest = { askRemove = false },
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("¿Quitar “$title” de su biblioteca?") },
        text = { Text(if (d == null) "Puede volver a agregarla cuando quiera." else "También se borrará la descarga de este aparato.") },
        confirmButton = {
            TvButton("Quitar de mi biblioteca", null) {
                askRemove = false
                // Como en Apple Music: si se quita de la biblioteca, también se borra la descarga.
                if (d != null) Downloads.delete(id)
                change(add = false)
            }
        },
        dismissButton = { TvButton("Cancelar", null, primary = false) { askRemove = false } },
    )
}

@Composable
private fun RoundIcon(icon: ImageVector, label: String, tint: androidx.compose.ui.graphics.Color, enabled: Boolean = true, onClick: () -> Unit) {
    Box(Modifier.size(44.dp).tvFocusable(CircleShape, grow = 1.12f) { if (enabled) onClick() }, Alignment.Center) {
        Icon(icon, label, Modifier.size(30.dp), tint = if (enabled) tint else tint.copy(alpha = 0.4f))
    }
}
