package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.Eq
import cr.ticovibes.app.EqOutputs
import cr.ticovibes.app.SleepTimer
import cr.ticovibes.app.SoundPrefs
import kotlinx.coroutines.delay

/** Sonido (igual que en el iPhone): crossfade / sin pausa, autoplay y ecualizador. Se guarda en este aparato. */
@Composable
fun SoundSettings() {
    val ctx = LocalContext.current
    var crossfade by remember { mutableIntStateOf(SoundPrefs.crossfade(ctx)) }
    var autoplay by remember { mutableStateOf(SoundPrefs.autoplay(ctx)) }
    var dj by remember { mutableStateOf(SoundPrefs.dj(ctx)) }
    val output = EqOutputs.current
    // Se conectó otra salida con la ventana abierta: se ve su ajuste.
    var level by remember { mutableStateOf(SoundPrefs.levelMode(ctx)) }
    var gains by remember(output) { mutableStateOf(SoundPrefs.eq(ctx)) }
    val sliderColors = SliderDefaults.colors(thumbColor = CR.Rojo, activeTrackColor = CR.Rojo, inactiveTrackColor = CR.Texto2.copy(alpha = 0.35f))
    fun setGains(g: List<Int>) { gains = g; SoundPrefs.setEq(ctx, g); SoundPrefs.rememberEqFor(ctx, output, g) }

    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Crossfade", Modifier.weight(1f), fontWeight = FontWeight.Bold)
            Text(if (crossfade == 0) "Sin pausa" else "$crossfade s", color = CR.Texto2)
        }
        Slider(crossfade.toFloat(), { crossfade = it.toInt(); SoundPrefs.setCrossfade(ctx, crossfade) }, valueRange = 0f..12f, steps = 11, colors = sliderColors)
        Text("Funde el final de una canción con el principio de la siguiente. En 0, las canciones van seguidas, sin pausa.",
            style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        Spacer(Modifier.height(14.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Autoplay", fontWeight = FontWeight.Bold)
                Text("Al terminar un álbum o una playlist, sigue con música parecida.", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            }
            Switch(autoplay, { autoplay = it; SoundPrefs.setAutoplay(ctx, it) },
                colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
        }
        Spacer(Modifier.height(14.dp))
        Text("Volumen parejo", fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(6.dp))
        Row {
            listOf("apagado" to "Apagado", "cancion" to "Por canción", "album" to "Por álbum").forEach { (k, label) ->
                val on = k == level
                Text(label, color = if (on) CR.OnAcento else CR.Blanco, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
                    modifier = Modifier.padding(end = 8.dp)
                        .tvFocusable(RoundedCornerShape(6.dp)) { level = k; SoundPrefs.setLevelMode(ctx, k) }
                        .background(if (on) CR.Rojo else CR.AzulPanel, RoundedCornerShape(6.dp))
                        .padding(horizontal = 12.dp, vertical = 8.dp))
            }
        }
        Spacer(Modifier.height(4.dp))
        Text("Hace que todas suenen igual de fuerte (EBU R128). «Por álbum» baja todo el disco por igual y respeta las canciones suaves.",
            style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        Spacer(Modifier.height(14.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Modo DJ", fontWeight = FontWeight.Bold)
                Text("El autoplay elige canciones de tono y tempo compatibles, el cruce dura según el ritmo y empieza cuando la canción que sale baja de volumen.",
                    style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            }
            Switch(dj, { dj = it; SoundPrefs.setDj(ctx, it) },
                colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
        }
        Spacer(Modifier.height(14.dp))
        Text("Ecualizador", fontWeight = FontWeight.Bold)
        val current = Eq.PRESETS.firstOrNull { it.second == gains }?.first ?: "Personalizado"
        Text(current, color = CR.Texto2)
        Spacer(Modifier.height(6.dp))
        // Ajustes listos, en una fila que se desliza (con el control de la tele también).
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            Eq.PRESETS.forEach { (name, g) ->
                val on = name == current
                Text(name, color = if (on) CR.OnAcento else CR.Blanco, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
                    modifier = Modifier.padding(end = 8.dp)
                        .tvFocusable(RoundedCornerShape(6.dp)) { setGains(g) }
                        .background(if (on) CR.Rojo else CR.AzulPanel, RoundedCornerShape(6.dp))
                        .padding(horizontal = 12.dp, vertical = 8.dp))
            }
        }
        Spacer(Modifier.height(8.dp))
        Eq.BANDS.forEachIndexed { i, hz ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (hz >= 1000) "${hz / 1000}k" else "$hz", Modifier.width(44.dp), color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                Slider(gains[i].toFloat(), { v -> setGains(gains.toMutableList().also { it[i] = v.toInt() }) },
                    valueRange = -12f..12f, steps = 23, colors = sliderColors, modifier = Modifier.weight(1f))
                Text((if (gains[i] > 0) "+" else "") + gains[i], Modifier.width(36.dp), color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            }
        }
        Text("Se guarda para «$output»: cada audífono o parlante recuerda su ajuste y cambia solo al conectarlo. " +
            "Con el ecualizador prendido, el Dolby Atmos suena en estéreo. En «Plano» la música va tal cual.",
            style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
    }
}

/** Ventana de Sonido desde "Reproduciendo". */
@Composable
fun SoundDialog(onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("Sonido") },
        text = { Column(Modifier.verticalScroll(rememberScrollState())) { SoundSettings() } },
        confirmButton = { TvButton("Listo", null) { onDismiss() } },
    )
}

/** La luna de "Reproduciendo": temporizador para dormir. */
@Composable
fun SleepTimerButton(radio: Boolean) {
    var open by remember { mutableStateOf(false) }
    val on = SleepTimer.endsAt != null || SleepTimer.endOfSong
    // En libros y podcasts se para al terminar el capítulo (o el episodio).
    val listen = cr.ticovibes.app.Listen.isListen(cr.ticovibes.app.MusicService.instance?.currentMediaItem)
    // Cuenta regresiva en el menú.
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(open) { while (open) { now = System.currentTimeMillis(); delay(1000) } }
    Box {
        Box(Modifier.size(48.dp).tvFocusable(CircleShape, grow = 1.12f) { open = true }, Alignment.Center) {
            Icon(Icons.Filled.Bedtime, "Temporizador para dormir", Modifier.size(26.dp), tint = if (on) CR.Rojo else CR.Texto2)
        }
        DropdownMenu(open, { open = false }) {
            if (on) {
                Text(SleepTimer.endsAt?.let { "Se detiene en ${formatTime((it - now).coerceAtLeast(0))}" } ?: if (listen) "Se detiene al terminar el capítulo" else "Se detiene al terminar la canción",
                    Modifier.padding(horizontal = 16.dp, vertical = 8.dp), color = CR.Texto2)
                DropdownMenuItem({ Text("Apagar el temporizador") }, { SleepTimer.cancel(); open = false })
                HorizontalDivider()
            }
            listOf(5, 15, 30, 45, 60).forEach { m ->
                DropdownMenuItem({ Text(if (m == 60) "1 hora" else "$m minutos") }, { SleepTimer.set(m); open = false })
            }
            if (listen) DropdownMenuItem({ Text("Al terminar el capítulo") }, { cr.ticovibes.app.Listen.sleepAtChapterEnd(); open = false })
            else if (!radio) DropdownMenuItem({ Text("Al terminar la canción") }, { SleepTimer.atEndOfSong(); open = false })
        }
    }
}
