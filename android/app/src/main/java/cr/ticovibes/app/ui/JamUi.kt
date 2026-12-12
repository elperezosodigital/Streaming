package cr.ticovibes.app.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.Jam
import cr.ticovibes.app.VerJuntos
import cr.ticovibes.app.data.Api

/** Botón de Escuchar juntos en Reproduciendo (arriba, junto al temporizador), igual que en el iPhone. */
@Composable
fun JamButton() {
    var open by remember { mutableStateOf(false) }
    val on = Jam.code != null
    Box(Modifier.size(48.dp).tvFocusable(CircleShape, grow = 1.12f) { open = true }, Alignment.Center) {
        Icon(if (on) Icons.Filled.Groups else Icons.Filled.Group, "Escuchar juntos", Modifier.size(26.dp), tint = if (on) CR.Rojo else CR.Texto2)
    }
    if (open) JamDialog { open = false }
}

/** Escuchar juntos: empezar una sesión, unirse con el código o ver quién está. */
@Composable
fun JamDialog(onClose: () -> Unit) {
    val ctx = LocalContext.current
    var sessions by remember { mutableStateOf<List<Api.JamState>>(emptyList()) }
    var codeText by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { Jam.error = null; sessions = Jam.openSessions(ctx) }
    val s = Jam.state
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("Escuchar juntos") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (s != null) {
                    Text("Código", color = CR.Texto2, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
                    Text(s.code, fontSize = 44.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace, letterSpacing = 8.sp,
                        color = CR.Rojo, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
                    Text("Las demás personas de la casa abren Escuchar juntos y tocan esta sesión o escriben el código. Todos oyen lo mismo; cualquiera puede pausar, saltar o agregar canciones.",
                        color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    Text("Escuchando", fontWeight = FontWeight.SemiBold)
                    s.members.forEach { m ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Filled.Person, null, tint = CR.Texto2, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(m.name + if (m.userId == s.hostId) " · la empezó" else "")
                        }
                    }
                    TvButton(if (Jam.isHost) "Terminar la sesión para todos" else "Salir de la sesión", Icons.Filled.Close, primary = false,
                        modifier = Modifier.fillMaxWidth()) { Jam.leave() }
                } else {
                    Text("Escuchen la misma música al mismo tiempo, cada quien en su aparato (como Jam de Spotify).",
                        color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    TvButton("Empezar con lo que estoy oyendo", Icons.Filled.PlayCircle, modifier = Modifier.fillMaxWidth()) { Jam.start(ctx) }
                    if (sessions.isNotEmpty()) {
                        Text("Sesiones abiertas en la casa", fontWeight = FontWeight.SemiBold)
                        sessions.forEach { o ->
                            TvButton("Unirse a ${o.hostName ?: "otra persona"} (${o.code})", Icons.Filled.Groups, primary = false,
                                modifier = Modifier.fillMaxWidth()) { Jam.join(ctx, o.code) }
                        }
                    }
                    Text("Unirse con el código", fontWeight = FontWeight.SemiBold)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(codeText, { v -> codeText = v.filter { it.isDigit() }.take(4) }, singleLine = true,
                            label = { Text("4 números") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            keyboardActions = closeKeyboard(), modifier = Modifier.weight(1f))
                        Spacer(Modifier.width(8.dp))
                        TextButton({ Jam.join(ctx, codeText) }, enabled = codeText.length == 4) { Text("Unirse") }
                    }
                }
                Jam.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = { TextButton(onClose) { Text("Listo") } },
    )
}

/** Ver juntos: unirse a una película que otra persona está viendo (se empieza desde el reproductor, ☰ Opciones). */
@Composable
fun VerJuntosDialog(onClose: () -> Unit) {
    val ctx = LocalContext.current
    var sessions by remember { mutableStateOf<List<Api.JamState>>(emptyList()) }
    var codeText by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { VerJuntos.error = null; sessions = VerJuntos.openSessions(ctx) }
    val s = VerJuntos.state
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("Ver juntos") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (s != null) {
                    Text("Código", color = CR.Texto2, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
                    Text(s.code, fontSize = 44.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace, letterSpacing = 8.sp,
                        color = CR.Rojo, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
                    Text("Viendo: " + s.members.joinToString(", ") { it.name })
                    TvButton(if (VerJuntos.isHost) "Terminar Ver juntos para todos" else "Salir de Ver juntos", Icons.Filled.Close, primary = false,
                        modifier = Modifier.fillMaxWidth()) { VerJuntos.leave() }
                } else {
                    Text("Vean la misma película o serie al mismo tiempo, cada quien en su pantalla (como Teleparty). Para empezar, ponga una película y toque Opciones → Ver juntos.",
                        color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    if (sessions.isNotEmpty()) {
                        Text("Viendo ahora en la casa", fontWeight = FontWeight.SemiBold)
                        sessions.forEach { o ->
                            TvButton("Unirse a ${o.hostName ?: "otra persona"} (${o.code})", Icons.Filled.Groups, primary = false,
                                modifier = Modifier.fillMaxWidth()) { VerJuntos.join(ctx, o.code, onClose) }
                        }
                    }
                    Text("Unirse con el código", fontWeight = FontWeight.SemiBold)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(codeText, { v -> codeText = v.filter { it.isDigit() }.take(4) }, singleLine = true,
                            label = { Text("4 números") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            keyboardActions = closeKeyboard(), modifier = Modifier.weight(1f))
                        Spacer(Modifier.width(8.dp))
                        TextButton({ VerJuntos.join(ctx, codeText, onClose) }, enabled = codeText.length == 4) { Text("Unirse") }
                    }
                }
                VerJuntos.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = { TextButton(onClose) { Text("Listo") } },
    )
}
