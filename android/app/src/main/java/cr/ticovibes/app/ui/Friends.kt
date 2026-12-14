package cr.ticovibes.app.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material.icons.filled.PersonRemove
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Friends
import cr.ticovibes.app.data.UserProfile
import kotlinx.coroutines.launch

/**
 * Ventana al entrar para quien todavía no tiene correo (o PIN). No se cierra hasta guardarlos:
 * desde ahora se entra a TicoVibes con el correo y el PIN.
 */
@Composable
fun CompleteAccountDialog(me: UserProfile, api: Api, onDone: (UserProfile) -> Unit) {
    var email by remember { mutableStateOf("") }
    var pin by remember { mutableStateOf("") }
    var pin2 by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val minPin = if (me.isAdmin) 6 else 4
    AlertDialog(
        onDismissRequest = {},
        properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false),
        title = { Text(if (me.needsEmail) "Pon tu correo electrónico" else "Ponle un PIN a tu cuenta") },
        text = {
            Column {
                Text(
                    if (me.needsEmail) "Desde ahora se entra a TicoVibes con el correo y el PIN. Escríbelo una vez y queda guardado; también sirve para recuperar el PIN si se te olvida."
                    else "Desde ahora se entra a TicoVibes con el correo y el PIN.",
                    color = CR.Texto2,
                )
                Spacer(Modifier.height(12.dp))
                if (me.needsEmail) {
                    OutlinedTextField(email, { email = it.take(120) }, label = { Text("tu@correo.com") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                }
                if (me.needsPin) {
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(pin, { pin = it.filter(Char::isDigit).take(12) }, label = { Text("PIN nuevo ($minPin números o más)") }, singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword), keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(pin2, { pin2 = it.filter(Char::isDigit).take(12) }, label = { Text("Repite el PIN") }, singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword), keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                }
                error?.let { Spacer(Modifier.height(8.dp)); Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            if (busy) CircularProgressIndicator(Modifier.size(24.dp), color = CR.Rojo)
            else TvButton("Guardar", Icons.Filled.Check) {
                error = null
                if (me.needsEmail && email.isBlank()) { error = "Escribe tu correo"; return@TvButton }
                if (me.needsPin && pin.length < minPin) { error = "El PIN debe tener $minPin números o más"; return@TvButton }
                if (me.needsPin && pin != pin2) { error = "Los PIN no coinciden"; return@TvButton }
                busy = true
                scope.launch {
                    runCatching { api.completeAccount(email.trim(), pin) }
                        .onSuccess(onDone)
                        .onFailure { error = it.message ?: "No se pudo guardar" }
                    busy = false
                }
            }
        },
    )
}

/**
 * Amigos (en el perfil): nadie ve lo tuyo (playlists compartidas, lo que escuchas y lo que ves) a menos que sea
 * tu amigo. Se agrega con el correo; cuando la otra persona acepta, se ven los dos.
 */
@Composable
fun FriendsSection(api: Api) {
    var data by remember { mutableStateOf<Friends?>(null) }
    var email by remember { mutableStateOf("") }
    var message by remember { mutableStateOf<String?>(null) }
    var confirmRemove by remember { mutableStateOf<UserProfile?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(api.baseUrl) { runCatching { api.friends() }.onSuccess { data = it }.onFailure { message = it.message } }
    fun run(action: suspend () -> Friends) {
        scope.launch {
            runCatching { action() }
                .onSuccess { d ->
                    data = d; message = d.message
                    if (d.message != null) email = ""
                    // Las playlists compartidas cambian con los amigos.
                    cr.ticovibes.app.MyMusic.reload(api)
                }
                .onFailure { message = it.message ?: "No se pudo" }
        }
    }

    Column(Modifier.widthIn(max = 560.dp).padding(horizontal = 6.dp)) {
        Text("Nadie ve lo tuyo (playlists compartidas, lo que escuchas y lo que ves) a menos que sea tu amigo. Agrega a alguien con su correo: cuando acepte, se ven los dos.",
            color = CR.Texto2)
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(email, { email = it.take(120) }, label = { Text("Correo de tu amigo") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), keyboardActions = closeKeyboard(), modifier = Modifier.weight(1f).tvTypeOnClick())
            Spacer(Modifier.width(10.dp))
            TvButton("Mandar", Icons.Filled.PersonAdd) { if (email.isNotBlank()) run { api.addFriend(email.trim()) } }
        }
        message?.let { Spacer(Modifier.height(6.dp)); Text(it, color = CR.Texto2) }
        val d = data
        if (d != null) {
            if (d.incoming.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                Text("Te quieren agregar", fontWeight = FontWeight.Bold)
                d.incoming.forEach { r ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        r.user?.let { Avatar(it, api, 40.dp); Spacer(Modifier.width(12.dp)); Text(it.name, Modifier.weight(1f)) }
                        TvButton("Aceptar", Icons.Filled.Check) { run { api.acceptFriend(r.id) } }
                        Spacer(Modifier.width(8.dp))
                        TvButton("Rechazar", Icons.Filled.Close, primary = false) { run { api.dropFriendRequest(r.id) } }
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            Text(if (d.friends.isEmpty()) "Tus amigos" else "Tus amigos (${d.friends.size})", fontWeight = FontWeight.Bold)
            if (d.friends.isEmpty()) Text("Todavía no tienes amigos en TicoVibes.", color = CR.Texto2)
            d.friends.forEach { f ->
                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(f, api, 40.dp); Spacer(Modifier.width(12.dp)); Text(f.name, Modifier.weight(1f))
                    TvButton("Quitar", Icons.Filled.PersonRemove, primary = false) { confirmRemove = f }
                }
            }
            if (d.outgoing.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                Text("Esperando respuesta", fontWeight = FontWeight.Bold)
                d.outgoing.forEach { r ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(r.email.orEmpty(), Modifier.weight(1f))
                        TvButton("Cancelar", Icons.Filled.Close, primary = false) { run { api.dropFriendRequest(r.id) } }
                    }
                }
            }
        }
    }

    confirmRemove?.let { f ->
        AlertDialog(
            onDismissRequest = { confirmRemove = null },
            title = { Text("¿Quitar a ${f.name} de tus amigos?") },
            text = { Text("Ya no verán lo del otro.") },
            confirmButton = { TvButton("Quitar", Icons.Filled.PersonRemove) { confirmRemove = null; run { api.removeFriend(f.id) } } },
            dismissButton = { TvButton("Cancelar", null, primary = false) { confirmRemove = null } },
        )
    }
}
