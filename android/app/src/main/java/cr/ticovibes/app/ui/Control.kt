package cr.ticovibes.app.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Route
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Reportar un problema, mis aparatos y el correo semanal. Igual que el iPhone (UI/ControlViews.swift). */

private val REPORT_KINDS = listOf(
    "subtitulos" to "Subtítulos malos o desfasados",
    "audio" to "Audio malo o en otro idioma",
    "video" to "El video se ve mal o se traba",
    "titulo" to "Título, portada o información equivocada",
    "episodio" to "Episodio equivocado o en desorden",
    "otro" to "Otro problema",
)

/** La calidad pedida, o el tope que puso el administrador para fuera de casa si la pasa. */
fun capQuality(q: String, cap: String): String {
    val order = listOf("480", "720", "1080", "original")
    if (cap.isEmpty() || cap !in order) return q
    return if (order.indexOf(q) > order.indexOf(cap)) cap else q
}

/** Botón «Reportar un problema» en la ficha de una película o serie: le llega al administrador. */
@Composable
fun ReportButton(id: String, title: String, api: Api) {
    if (Route.away) return
    var open by remember { mutableStateOf(false) }
    TvButton("Reportar un problema", Icons.Filled.Flag, primary = false) { open = true }
    if (!open) return
    val scope = rememberCoroutineScope()
    var kind by remember { mutableStateOf("subtitulos") }
    var note by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf<String?>(null) }
    var sent by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text("Reportar un problema") },
        text = {
            Column {
                Text(title, color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(6.dp))
                REPORT_KINDS.forEach { (value, label) ->
                    Row(Modifier.fillMaxWidth().selectable(selected = kind == value, onClick = { kind = value }),
                        verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = kind == value, onClick = { kind = value })
                        Text(label)
                    }
                }
                OutlinedTextField(note, { note = it.take(300) }, label = { Text("Detalle (opcional)") }, modifier = Modifier.fillMaxWidth())
                if (sent) Text("Reporte enviado. El administrador lo va a revisar.", color = CR.Texto2)
                msg?.let { Text(it, color = CR.Dorado) }
            }
        },
        confirmButton = {
            TextButton(enabled = !sent, onClick = {
                scope.launch {
                    runCatching { api.report(id, kind, note) }
                        .onSuccess { sent = true; delay(1200); open = false; sent = false; note = "" }
                        .onFailure { msg = it.message ?: "No se pudo enviar el reporte." }
                }
            }) { Text("Enviar") }
        },
        dismissButton = { TextButton(onClick = { open = false }) { Text("Cancelar") } },
    )
}

/** Perfil: los aparatos donde la cuenta sigue abierta (se cierran a distancia) y el correo de los domingos. */
@Composable
fun DevicesSettings(api: Api) {
    val scope = rememberCoroutineScope()
    var sessions by remember { mutableStateOf<List<Api.DeviceSession>>(emptyList()) }
    var extras by remember { mutableStateOf<Api.MeExtras?>(null) }
    var msg by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        runCatching { api.sessions() }.onSuccess { sessions = it }
        runCatching { api.meExtras() }.onSuccess { extras = it }
    }
    Column {
        sessions.forEach { s ->
            Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(s.device, fontWeight = FontWeight.Bold)
                    Text(if (s.current) "Este aparato" else "Última vez ${whenText(s.lastSeen)}", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                }
                if (!s.current) TvButton("Cerrar sesión", null, primary = false) {
                    scope.launch {
                        runCatching { api.closeSession(s.id) }
                            .onSuccess { sessions = sessions.filter { it.id != s.id } }
                            .onFailure { msg = "No se pudo cerrar esa sesión." }
                    }
                }
            }
        }
        Text("Aquí están los aparatos donde tu cuenta sigue abierta. Si no reconoces uno, ciérralo y cambia tu PIN.",
            style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        val e = extras
        if (e != null && e.hasEmail) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Correo de los domingos con lo nuevo", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                Switch(e.boletin, { on ->
                    extras = e.copy(boletin = on)
                    scope.launch { runCatching { api.setBoletin(on) } }
                }, colors = SwitchDefaults.colors(checkedThumbColor = CR.Blanco, checkedTrackColor = CR.Rojo))
            }
        }
        msg?.let { Text(it, color = CR.Dorado) }
    }
}

private fun whenText(ms: Long): String {
    if (ms <= 0) return "desconocida"
    return android.text.format.DateUtils.getRelativeTimeSpanString(ms, System.currentTimeMillis(), android.text.format.DateUtils.MINUTE_IN_MILLIS).toString()
}
