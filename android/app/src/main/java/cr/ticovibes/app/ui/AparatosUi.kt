package cr.ticovibes.app.ui

import cr.ticovibes.app.data.Prefs
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.VolumeDown
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.Aparatos
import cr.ticovibes.app.MusicService
import cr.ticovibes.app.RemoteControl
import cr.ticovibes.app.SoundPrefs
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject

// Mis aparatos (como Spotify Connect) y grupos de varios cuartos. Igual que en el iPhone (UI/AparatosViews.swift).

private fun kindIcon(kind: String): ImageVector = when (kind) {
    "tv" -> Icons.Filled.Tv
    "web", "computadora" -> Icons.Filled.Computer
    "reloj" -> Icons.Filled.Watch
    else -> Icons.Filled.Smartphone
}

/** Botón de Mis aparatos en Reproduciendo (arriba, junto a Escuchar juntos). */
@Composable
fun AparatosButton() {
    var open by remember { mutableStateOf(false) }
    val on = Aparatos.group != null
    Box(Modifier.size(48.dp).tvFocusable(CircleShape, grow = 1.12f) { open = true }, Alignment.Center) {
        Icon(Icons.Filled.Speaker, "Mis aparatos", Modifier.size(26.dp), tint = if (on) CR.Rojo else CR.Texto2)
    }
    if (open) AparatosDialog { open = false }
}

@Composable
fun AparatosDialog(onClose: () -> Unit) {
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("Mis aparatos") },
        text = { Column(Modifier.verticalScroll(rememberScrollState())) { AparatosPanel() } },
        confirmButton = { TvButton("Listo", null) { onClose() } },
    )
}

/** Barra «Sonando en <aparato>» encima del mini reproductor, cuando suena música en otro aparato mío. */
@Composable
fun SonandoEnBar(d: Api.Aparato, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    val st = d.state
    Row(
        modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp)
            .tvFocusable(RoundedCornerShape(8.dp), grow = 1.01f) { open = true }
            .background(CR.AzulPanel).padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(kindIcon(d.kind), null, tint = CR.Rojo, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text("Sonando en ${d.name}", color = CR.Rojo, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodySmall, maxLines = 1)
            Text(listOfNotNull(st?.title, st?.artist).filter { it.isNotBlank() }.joinToString(" · "), color = CR.Texto2,
                style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { Aparatos.command(d, JSONObject().put("action", if (st?.playing == true) "pause" else "resume")) }.padding(6.dp)) {
            Icon(if (st?.playing == true) Icons.Filled.Pause else Icons.Filled.PlayArrow, if (st?.playing == true) "Pausa" else "Reproducir", Modifier.size(26.dp))
        }
    }
    if (open) AparatosDialog { open = false }
}

/** Lo de adentro de Mis aparatos (en la ventana, en Música del celular y en la pestaña de la tele). */
@Composable
fun AparatosPanel() {
    val ctx = LocalContext.current
    val me = remember { Aparatos.id(ctx) }
    var expanded by remember { mutableStateOf<String?>(null) }
    var newGroup by remember { mutableStateOf(false) }
    var delayMs by remember { mutableFloatStateOf(Aparatos.delayMs.toFloat()) }
    LaunchedEffect(Unit) {
        Aparatos.start(ctx)
        Aparatos.refresh()
        delayMs = Aparatos.delayMs.toFloat()
        while (true) { delay(4000); Aparatos.refresh() }
    }
    val others = Aparatos.devices.filter { it.id != me }
    val lib = RemoteControl.library
    val sliderColors = SliderDefaults.colors(thumbColor = CR.Rojo, activeTrackColor = CR.Rojo, inactiveTrackColor = CR.Texto2.copy(alpha = 0.35f))
    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.padding(bottom = 24.dp)) {
        Aparatos.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
        Text("Mis aparatos", fontWeight = FontWeight.Bold)
        if (others.isEmpty()) Text("No hay otros aparatos suyos abiertos ahora. Abra TicoVibes en la tele, la compu u otro celular con su misma cuenta.",
            color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
        others.forEach { d ->
            val st = d.state
            Column(Modifier.fillMaxWidth().background(CR.AzulNoche, RoundedCornerShape(6.dp)).padding(10.dp)) {
                Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { expanded = if (expanded == d.id) null else d.id },
                    verticalAlignment = Alignment.CenterVertically) {
                    Icon(kindIcon(d.kind), null, tint = if (st?.playing == true) CR.Rojo else CR.Texto2, modifier = Modifier.size(26.dp))
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text(d.name, fontWeight = FontWeight.SemiBold)
                        Text(if (st?.id != null) (if (st.playing) "Sonando: " else "En pausa: ") + st.title + (if (st.artist.isNotBlank()) " · ${st.artist}" else "") else "Sin música",
                            color = CR.Texto2, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Icon(if (expanded == d.id) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore, null, tint = CR.Texto2)
                }
                if (expanded == d.id) {
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.tvFocusable(CircleShape) { Aparatos.command(d, JSONObject().put("action", "previous")) }.padding(8.dp)) { Icon(Icons.Filled.SkipPrevious, "Anterior") }
                        Box(Modifier.tvFocusable(CircleShape) { Aparatos.command(d, JSONObject().put("action", if (st?.playing == true) "pause" else "resume")) }.padding(8.dp)) {
                            Icon(if (st?.playing == true) Icons.Filled.Pause else Icons.Filled.PlayArrow, if (st?.playing == true) "Pausa" else "Reproducir", Modifier.size(34.dp))
                        }
                        Box(Modifier.tvFocusable(CircleShape) { Aparatos.command(d, JSONObject().put("action", "next")) }.padding(8.dp)) { Icon(Icons.Filled.SkipNext, "Siguiente") }
                    }
                    var vol by remember(d.id) { mutableFloatStateOf((st?.volume ?: 1.0).toFloat()) }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.AutoMirrored.Filled.VolumeDown, null, tint = CR.Texto2)
                        Slider(vol, { vol = it }, onValueChangeFinished = { Aparatos.command(d, JSONObject().put("action", "volume").put("v", vol.toDouble())) },
                            colors = sliderColors, modifier = Modifier.weight(1f))
                        Icon(Icons.AutoMirrored.Filled.VolumeUp, null, tint = CR.Texto2)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (st?.id != null) TvButton("Pasar aquí", Icons.Filled.Download) { Aparatos.transfer(d.id, me) }
                        if (MusicService.instance?.currentMediaItem != null) TvButton("Pasar allá", Icons.Filled.Upload, primary = false) { Aparatos.transfer(me, d.id) }
                    }
                    val q = st?.queue.orEmpty()
                    if (q.isNotEmpty()) {
                        ResolveIds(Prefs(LocalContext.current).api(), lib, remember(q) { q.take(30) })
                        Text("Fila", color = CR.Texto2, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 8.dp))
                        q.take(30).forEachIndexed { i, id ->
                            val it = lib?.byId(id)
                            Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(4.dp), grow = 1.01f) { Aparatos.command(d, JSONObject().put("action", "jump").put("index", i)) }
                                .padding(vertical = 6.dp)) {
                                Text(it?.title ?: "Canción", Modifier.weight(1f), color = if (i == st?.index) CR.Rojo else CR.Blanco, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(it?.artist ?: "", color = CR.Texto2, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                            }
                        }
                        val curId = MusicService.instance?.currentMediaItem?.mediaId
                        if (curId != null && lib?.byId(curId)?.isAudio.let { it == true || (it == null && lib?.catalogOnly == true) }) {
                            TextButton({ Aparatos.command(d, JSONObject().put("action", "add").put("ids", JSONArray(listOf(curId)))) }) {
                                Text("Agregar la canción de aquí a su fila", color = CR.Rojo)
                            }
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(6.dp))
        Text("Grupos (varios cuartos)", fontWeight = FontWeight.Bold)
        Text("Un grupo suena la misma canción a la vez en todos sus aparatos, sincronizados por la hora del servidor.",
            color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
        Aparatos.groups.forEach { g ->
            Column(Modifier.fillMaxWidth().background(CR.AzulNoche, RoundedCornerShape(6.dp)).padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(g.name, fontWeight = FontWeight.SemiBold)
                        Text(g.members.joinToString(", ") { it.name + if (!it.online) " (apagado)" else "" }, color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                        g.current?.let { c ->
                            ResolveIds(Prefs(LocalContext.current).api(), lib, remember(c) { listOf(c) })
                            Text((if (g.playing) "Sonando: " else "En pausa: ") + (lib?.byId(c)?.title ?: "Canción"),
                                color = if (g.playing) CR.Rojo else CR.Texto2, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                        }
                    }
                    if (Aparatos.group?.id == g.id) Icon(Icons.Filled.Check, "Este aparato está en el grupo", tint = CR.Rojo)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TvButton("Poner lo de aquí", Icons.Filled.PlayArrow) { Aparatos.playHere(g) }
                    if (g.queue.isNotEmpty()) TvButton(if (g.playing) "Pausa" else "Seguir", if (g.playing) Icons.Filled.Pause else Icons.Filled.PlayArrow, primary = false) {
                        Aparatos.groupAction(g, if (g.playing) "pause" else "resume")
                    }
                    if (g.queue.isNotEmpty()) TvButton("Siguiente", Icons.Filled.SkipNext, primary = false) { Aparatos.groupAction(g, "next") }
                }
                TextButton({ Aparatos.deleteGroup(g) }) { Text("Borrar grupo", color = MaterialTheme.colorScheme.error) }
            }
        }
        if (Aparatos.devices.size >= 2) TvButton("Nuevo grupo", Icons.Filled.Add, primary = false) { newGroup = true }

        Spacer(Modifier.height(6.dp))
        Text("Este aparato", fontWeight = FontWeight.Bold)
        var myName by remember { mutableStateOf(cr.ticovibes.app.data.Prefs(ctx).deviceName.ifBlank { Aparatos.name(ctx) }) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(myName, { myName = it.take(40) }, label = { Text("Nombre de este aparato") }, singleLine = true,
                shape = RoundedCornerShape(6.dp), keyboardActions = closeKeyboard(), modifier = Modifier.weight(1f).tvTypeOnClick())
            Spacer(Modifier.width(8.dp))
            TvButton("Guardar", null, primary = false) {
                cr.ticovibes.app.data.Prefs(ctx).deviceName = myName.trim()
                RemoteControl.start(ctx) // con el nombre nuevo (también para Siri y Alexa)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Retraso", Modifier.weight(1f))
            Text("${delayMs.toInt()} ms", color = CR.Texto2)
        }
        Slider(delayMs, { delayMs = (it / 10).toInt() * 10f }, valueRange = -500f..1000f, onValueChangeFinished = { Aparatos.setDelay(delayMs.toInt()) }, colors = sliderColors)
        Text("Si en un grupo este aparato se oye atrasado (pasa con parlantes Bluetooth), súbale el retraso hasta que suene parejo con los demás.", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Volumen de TicoVibes aquí", Modifier.weight(1f))
        }
        var myVol by remember { mutableFloatStateOf(SoundPrefs.volume(ctx)) }
        Slider(myVol, { myVol = it; SoundPrefs.setVolume(ctx, it) }, colors = sliderColors)
    }
    if (newGroup) NewGroupDialog(me) { newGroup = false }
}

@Composable
private fun NewGroupDialog(me: String, onClose: () -> Unit) {
    var name by remember { mutableStateOf("Toda la casa") }
    var picked by remember { mutableStateOf(Aparatos.devices.map { it.id }.toSet()) }
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("Nuevo grupo") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                OutlinedTextField(name, { name = it }, label = { Text("Nombre") }, singleLine = true, shape = RoundedCornerShape(6.dp))
                Text("Escoja al menos dos aparatos.", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                Aparatos.devices.forEach { d ->
                    Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(4.dp), grow = 1.01f) {
                        picked = if (d.id in picked) picked - d.id else picked + d.id
                    }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(d.id in picked, { on -> picked = if (on) picked + d.id else picked - d.id })
                        Icon(kindIcon(d.kind), null, tint = CR.Texto2)
                        Spacer(Modifier.width(8.dp))
                        Text(d.name + if (d.id == me) " (este)" else "")
                    }
                }
            }
        },
        confirmButton = { TvButton("Crear", null) { if (picked.size >= 2) { Aparatos.createGroup(name, picked.toList()); onClose() } } },
        dismissButton = { TvButton("Cancelar", null, primary = false) { onClose() } },
    )
}
