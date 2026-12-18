package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.VideoPrefs
import kotlinx.coroutines.launch

/**
 * «Películas y series» en el perfil (igual que en el iPhone y la web): idioma del audio, subtítulos y cómo
 * se ven, siguiente episodio solo y saltar las intros. Se guarda en el perfil del servidor.
 */
@Composable
fun VideoSettings(api: Api, prefs: Prefs) {
    var p by remember { mutableStateOf(prefs.videoPrefs) }
    val scope = rememberCoroutineScope()
    fun save(n: VideoPrefs) { p = n; prefs.videoPrefs = n; scope.launch { runCatching { api.saveVideoPrefs(n) } } }

    @Composable
    fun Choice(title: String, options: List<Pair<String, String>>, current: String, onPick: (String) -> Unit) {
        Text(title, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(4.dp))
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            options.forEach { (value, label) ->
                val on = value == current
                Text(label, color = if (on) CR.OnAcento else CR.Blanco, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
                    modifier = Modifier.padding(end = 8.dp)
                        .tvFocusable(RoundedCornerShape(6.dp)) { onPick(value) }
                        .background(if (on) CR.Rojo else CR.AzulPanel, RoundedCornerShape(6.dp))
                        .padding(horizontal = 12.dp, vertical = 8.dp))
            }
        }
        Spacer(Modifier.height(12.dp))
    }

    Column {
        Choice("Idioma del audio", listOf("" to "El original", "es" to "Español", "en" to "Inglés", "pt" to "Portugués",
            "fr" to "Francés", "it" to "Italiano", "ja" to "Japonés", "ko" to "Coreano"), p.audioLang) { save(p.copy(audioLang = it)) }
        Choice("Subtítulos", listOf("auto" to "Si el audio no es español", "es" to "Siempre en español", "en" to "Siempre en inglés",
            "off" to "Sin subtítulos"), p.subLang) { save(p.copy(subLang = it)) }
        Choice("Tamaño de la letra", listOf("s" to "Pequeña", "m" to "Normal", "l" to "Grande", "xl" to "Muy grande"), p.subSize) { save(p.copy(subSize = it)) }
        Choice("Color de la letra", listOf("white" to "Blanca", "yellow" to "Amarilla", "cyan" to "Celeste", "green" to "Verde"), p.subColor) { save(p.copy(subColor = it)) }
        Choice("Fondo", listOf("shadow" to "Sombra", "box" to "Caja oscura", "none" to "Nada"), p.subBg) { save(p.copy(subBg = it)) }
        // Muestra de cómo se ven.
        Box(Modifier.widthIn(max = 520.dp).fillMaxWidth()
            .background(Brush.linearGradient(listOf(Color(0xFF333355), Color(0xFF553333))), RoundedCornerShape(8.dp))
            .padding(vertical = 18.dp), contentAlignment = Alignment.Center) {
            Text("Así se ven tus subtítulos", color = Color(p.colorArgb), fontWeight = FontWeight.Bold, fontSize = (18 * p.sizeScale).sp,
                style = if (p.subBg == "none") MaterialTheme.typography.bodyLarge
                    else MaterialTheme.typography.bodyLarge.copy(shadow = androidx.compose.ui.graphics.Shadow(Color.Black, blurRadius = 6f)),
                modifier = Modifier.background(if (p.subBg == "box") Color(0xBF000000) else Color.Transparent, RoundedCornerShape(4.dp))
                    .padding(horizontal = 8.dp, vertical = 2.dp))
        }
        Spacer(Modifier.height(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Siguiente episodio solo", fontWeight = FontWeight.Bold)
                Text("En los créditos sale el siguiente con una cuenta de 10 segundos.", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            }
            Switch(p.autoNext, { save(p.copy(autoNext = it)) }, colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
        }
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Saltar las intros solo", fontWeight = FontWeight.Bold)
                Text("Sin tener que tocar «Omitir intro».", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            }
            Switch(p.autoSkipIntro, { save(p.copy(autoSkipIntro = it)) }, colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
        }
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Subtítulos solo diálogos", fontWeight = FontWeight.Bold)
                Text("Quita lo que describe sonidos: [música], (risas), ♪…", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
            }
            Switch(p.soloDialogos, { save(p.copy(soloDialogos = it)) }, colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
        }
        // Modo cine, realce de diálogos, pestaña Clips, mis escenas, Trakt y Letterboxd (VideoTvUi.kt).
        VideoTvSettings(api, prefs, p) { save(it) }
        Spacer(Modifier.height(8.dp))
        Text("Se guarda en tu perfil: vale igual en la web, el iPhone y la Fire TV.", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
    }
}
