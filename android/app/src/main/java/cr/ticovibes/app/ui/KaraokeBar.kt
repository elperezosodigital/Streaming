package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.RecordVoiceOver
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.KaraokeMode
import cr.ticovibes.app.data.Api

/**
 * Barra del karaoke debajo de la letra (celular y tablet, igual que en el iPhone): el micrófono prende o apaga el
 * modo cantar; prendido, la barrita baja o sube la voz del cantante. Mientras el servidor separa la voz, dice cuánto falta.
 * Si el servidor no tiene el karaoke instalado, no aparece.
 */
@Composable
fun PhoneKaraokeBar(api: Api, id: String) {
    LaunchedEffect(id) { KaraokeMode.check(api, id) }
    if (KaraokeMode.available != true) return
    val on = KaraokeMode.on
    Row(Modifier.fillMaxWidth().height(48.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier.size(44.dp).clip(CircleShape).background(if (on) Color.White.copy(alpha = 0.16f) else Color.Transparent)
                .tvFocusable(CircleShape, grow = 1.1f) { KaraokeMode.setOn(!on) },
            Alignment.Center,
        ) { Icon(Icons.Filled.Mic, if (on) "Apagar karaoke" else "Cantar (bajar la voz)", Modifier.size(26.dp), tint = if (on) CR.Rojo else CR.Blanco.copy(alpha = 0.75f)) }
        Spacer(Modifier.width(12.dp))
        when {
            on && KaraokeMode.singing -> {
                Icon(Icons.AutoMirrored.Filled.VolumeOff, null, Modifier.size(16.dp), tint = CR.Texto2)
                Slider(
                    value = KaraokeMode.voiceLevel, onValueChange = { KaraokeMode.setVoice(it) },
                    modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
                    colors = SliderDefaults.colors(thumbColor = CR.Blanco, activeTrackColor = CR.Blanco, inactiveTrackColor = CR.Texto2.copy(alpha = 0.35f)),
                )
                Icon(Icons.Filled.RecordVoiceOver, "Volumen de la voz", Modifier.size(16.dp), tint = CR.Texto2)
            }
            on -> KaraokeStatusText(KaraokeMode.status[id], Modifier.weight(1f))
            else -> Text("Cantar", fontWeight = FontWeight.SemiBold, color = CR.Texto2)
        }
    }
}

/** Qué está pasando mientras se quita la voz (mismos textos que en el iPhone). */
@Composable
fun KaraokeStatusText(s: Api.KaraokeStatus?, modifier: Modifier = Modifier, big: Boolean = false) {
    val size = if (big) 18.sp else 13.sp
    Column(modifier) {
        when (s?.state) {
            "working" -> {
                Text("Quitando la voz… ${eta(s.etaSec)}", fontSize = size, fontWeight = FontWeight.SemiBold, color = CR.Texto2)
                Spacer(Modifier.height(4.dp))
                LinearProgressIndicator(progress = { (s.progress ?: 0.0).toFloat() }, color = Color.White,
                    trackColor = Color.White.copy(alpha = 0.25f), modifier = Modifier.fillMaxWidth())
            }
            "queued" -> Text(if (s.waiting) "Esperando a que la PC termine de convertir un video…"
                else "En fila para quitar la voz (${s.position ?: 1}) ${eta(s.etaSec)}", fontSize = size, fontWeight = FontWeight.SemiBold, color = CR.Texto2)
            "error" -> Text("No se pudo quitar la voz: ${s.error ?: ""}", fontSize = size, color = CR.Texto2, maxLines = 2)
            else -> Text("Preparando karaoke…", fontSize = size, fontWeight = FontWeight.SemiBold, color = CR.Texto2)
        }
    }
}

private fun eta(s: Double?): String = when {
    s == null || s <= 0 -> ""
    s < 60 -> "(menos de 1 min)"
    else -> "(~${Math.round(s / 60)} min)"
}
