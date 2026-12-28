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
import cr.ticovibes.app.SoundPrefs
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

/** Botón junto a la foto del perfil para unirse con un toque a la sesión de un amigo (o ver la propia), igual que en el iPhone. */
@Composable
fun JamHeaderButton() {
    val ctx = LocalContext.current
    val owner = androidx.compose.ui.platform.LocalLifecycleOwner.current
    var open by remember { mutableStateOf(false) }
    // Cada 20 s, solo con la app en pantalla.
    LaunchedEffect(owner) {
        while (true) {
            if (owner.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) Jam.openSessions(ctx)
            kotlinx.coroutines.delay(20_000)
        }
    }
    if (Jam.code != null || Jam.friends.isNotEmpty()) {
        Box(Modifier.tvFocusable(RoundedCornerShape(20.dp)) { open = true }.padding(8.dp)) {
            Icon(Icons.Filled.Groups, "Escuchar juntos", tint = CR.Rojo)
        }
        Spacer(Modifier.width(4.dp))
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
                    Text("Tus amigos abren Escuchar juntos y tocan esta sesión o escriben el código. Todos oyen lo mismo; cualquiera puede pausar, saltar o agregar canciones.",
                        color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    Text("Escuchando", fontWeight = FontWeight.SemiBold)
                    s.members.forEach { m ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Filled.Person, null, tint = CR.Texto2, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(m.name + if (m.userId == s.hostId) " · la empezó" else "")
                        }
                    }
                    Jam.drift?.let { d ->
                        Text(if (kotlin.math.abs(d) < 0.15) "En sincronía con los demás."
                            else "Este aparato va ${String.format(java.util.Locale.US, "%.1f", kotlin.math.abs(d)).replace('.', ',')} s ${if (d > 0) "adelante" else "atrás"}; se está acomodando solo.",
                            color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    }
                    Text("Volumen de la música", fontWeight = FontWeight.SemiBold)
                    var vol by remember { mutableFloatStateOf(SoundPrefs.volume(ctx)) }
                    Slider(vol, { vol = it; SoundPrefs.setVolume(ctx, it) }, colors = SliderDefaults.colors(thumbColor = CR.Rojo, activeTrackColor = CR.Rojo))
                    Text("Solo cambia lo que oyes tú, no lo que oyen los demás.", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    TvButton(if (Jam.isHost) "Terminar la sesión para todos" else "Salir de la sesión", Icons.Filled.Close, primary = false,
                        modifier = Modifier.fillMaxWidth()) { Jam.leave(all = Jam.isHost) }
                } else {
                    Text("Escuchen la misma música al mismo tiempo, cada quien en su aparato (como Jam de Spotify).",
                        color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    TvButton("Empezar con lo que estoy oyendo", Icons.Filled.PlayCircle, modifier = Modifier.fillMaxWidth()) { Jam.start(ctx) }
                    if (sessions.isNotEmpty()) {
                        Text("Sesiones abiertas por tus amigos", fontWeight = FontWeight.SemiBold)
                        sessions.forEach { o ->
                            TvButton("Unirse a ${o.hostName ?: "otra persona"} (${o.code})", Icons.Filled.Groups, primary = false,
                                modifier = Modifier.fillMaxWidth()) { Jam.join(ctx, o.code) }
                        }
                    }
                    Text("Unirse con el código", fontWeight = FontWeight.SemiBold)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(codeText, { v -> codeText = v.filter { it.isDigit() }.take(4) }, singleLine = true,
                            label = { Text("4 números") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            keyboardActions = closeKeyboard(), modifier = Modifier.weight(1f).tvTypeOnClick())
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

/** Ver juntos: unirse a una película que otra persona está viendo (se empieza desde el reproductor, botón 👥 del menú de pausa). */
@Composable
fun VerJuntosDialog(onClose: () -> Unit) {
    val ctx = LocalContext.current
    var sessions by remember { mutableStateOf<List<Api.JamState>>(emptyList()) }
    var codeText by remember { mutableStateOf("") }
    var joining by remember { mutableStateOf(false) }
    // Las sesiones de los amigos se vuelven a pedir cada 3 s: si la otra persona empieza con este cuadro abierto, aparece sola.
    LaunchedEffect(Unit) {
        VerJuntos.error = null
        while (true) { sessions = VerJuntos.openSessions(ctx); kotlinx.coroutines.delay(3000) }
    }
    LaunchedEffect(VerJuntos.error) { if (VerJuntos.error != null) joining = false }
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    val view = androidx.compose.ui.platform.LocalView.current
    fun join(code: String) {
        if (joining) return
        joining = true
        keyboard?.hide(); hideIme(view)
        VerJuntos.error = null
        VerJuntos.join(ctx, code) { joining = false; onClose() }
    }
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
                        modifier = Modifier.fillMaxWidth()) { VerJuntos.leave(all = VerJuntos.isHost) }
                } else {
                    Text("Vean la misma película o serie al mismo tiempo, cada quien en su pantalla (como Teleparty). Para empezar, ponga una película, pause y toque 👥 Ver juntos.",
                        color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    if (sessions.isNotEmpty()) {
                        Text("Viendo ahora con tus amigos", fontWeight = FontWeight.SemiBold)
                        sessions.forEach { o ->
                            TvButton("Unirse a ${o.hostName ?: "otra persona"} (${o.code})", Icons.Filled.Groups, primary = false,
                                modifier = Modifier.fillMaxWidth()) { join(o.code) }
                        }
                    }
                    Text("Unirse con el código", fontWeight = FontWeight.SemiBold)
                    // En el Fire TV el botón de al lado no se alcanzaba con el control: al tener los 4 números se une sola
                    // (y también con Siguiente/Listo del teclado). El botón queda abajo, a lo ancho, para el celular.
                    OutlinedTextField(codeText, { v ->
                        codeText = v.filter { it.isDigit() }.take(4)
                        if (codeText.length == 4) join(codeText)
                    }, singleLine = true,
                        label = { Text("4 números") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        keyboardActions = closeKeyboard { if (codeText.length == 4) join(codeText) }, modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                    if (joining) Text("Uniéndose…", color = CR.Texto2)
                    else if (codeText.length == 4) TvButton("Unirse", Icons.Filled.Groups, modifier = Modifier.fillMaxWidth()) { join(codeText) }
                }
                VerJuntos.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = { TextButton(onClose) { Text("Listo") } },
    )
}
