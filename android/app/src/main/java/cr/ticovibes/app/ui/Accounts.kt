package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.Dns
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.AuthException
import cr.ticovibes.app.data.Login
import cr.ticovibes.app.data.UserProfile
import kotlinx.coroutines.launch

fun profileColor(p: UserProfile): Color =
    p.color?.let { runCatching { Color(android.graphics.Color.parseColor(it)) }.getOrNull() } ?: colorFor(p.name)

/** "¿Quién está viendo?": un cuadro por persona (hasta ~10), con PIN opcional. */
@Composable
fun ProfilesScreen(users: List<UserProfile>, api: Api, isTv: Boolean, onLoggedIn: (Login) -> Unit, onChangeServer: () -> Unit) {
    var chosen by remember { mutableStateOf<UserProfile?>(null) }
    var pin by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val first = remember { FocusRequester() }
    LaunchedEffect(isTv) { if (isTv) runCatching { first.requestFocus() } }

    fun login(u: UserProfile, p: String) {
        busy = true; error = null
        scope.launch {
            try { onLoggedIn(api.login(u.id, p)) }
            catch (e: AuthException) { error = "PIN incorrecto"; pin = "" }
            catch (e: Exception) { error = "No se pudo entrar: ${e.message}" }
            finally { busy = false }
        }
    }

    Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Spacer(Modifier.height(16.dp))
        Text("¿Quién está viendo?", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(24.dp))
        LazyVerticalGrid(GridCells.Adaptive(130.dp), Modifier.widthIn(max = 900.dp).weight(1f, fill = false)) {
            items(users, key = { it.id }) { u ->
                Column(Modifier.padding(10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(
                        Modifier.size(110.dp)
                            .then(if (u == users.first()) Modifier.focusRequester(first) else Modifier)
                            .tvFocusable(RoundedCornerShape(8.dp), grow = 1.08f) {
                                if (u.hasPin) { chosen = u; pin = ""; error = null } else login(u, "")
                            }
                            .background(profileColor(u)),
                        Alignment.Center,
                    ) {
                        Text(u.name.take(1).uppercase(), fontSize = 46.sp, fontWeight = FontWeight.Black, color = Color.White)
                        if (u.hasPin) Icon(Icons.Filled.Lock, null, Modifier.align(Alignment.BottomEnd).padding(6.dp).size(16.dp), tint = Color.White.copy(alpha = 0.8f))
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(u.name, color = CR.Blanco)
                }
            }
        }
        if (users.isEmpty()) Text("Todavía no hay usuarios. El administrador los crea desde la página web.", color = CR.Texto2)
        if (busy) CircularProgressIndicator(color = CR.Rojo)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Spacer(Modifier.height(16.dp))
        TvButton("Cambiar servidor", Icons.Filled.Dns, primary = false, onClick = onChangeServer)
    }

    chosen?.let { u ->
        val pinFocus = remember { FocusRequester() }
        LaunchedEffect(u.id) { runCatching { pinFocus.requestFocus() } }
        AlertDialog(
            onDismissRequest = { chosen = null },
            containerColor = CR.AzulPanel,
            shape = RoundedCornerShape(8.dp),
            title = { Text("PIN de ${u.name}") },
            text = {
                Column {
                    OutlinedTextField(
                        pin, { pin = it.filter(Char::isDigit).take(8) },
                        label = { Text("PIN") }, singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
                        modifier = Modifier.focusRequester(pinFocus),
                    )
                    error?.let { Spacer(Modifier.height(6.dp)); Text(it, color = MaterialTheme.colorScheme.error) }
                }
            },
            confirmButton = { TvButton("Entrar", Icons.Filled.ArrowForward) { login(u, pin); chosen = null } },
            dismissButton = { TvButton("Cancelar", null, primary = false) { chosen = null } },
        )
    }
}

/** Servidor recién instalado: crear el primer usuario (administrador). */
@Composable
fun SetupScreen(api: Api, onLoggedIn: (Login) -> Unit) {
    var name by remember { mutableStateOf("") }
    var pin by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Spacer(Modifier.height(24.dp))
        Text("Primer usuario", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
        Text("Será el administrador: podrá crear los demás perfiles.", color = CR.Texto2)
        Spacer(Modifier.height(20.dp))
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth()) {
            OutlinedTextField(name, { name = it.take(30) }, label = { Text("Tu nombre") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(10.dp))
            OutlinedTextField(pin, { pin = it.filter(Char::isDigit).take(8) }, label = { Text("PIN (opcional)") }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword), modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(18.dp))
            if (busy) CircularProgressIndicator(color = CR.Rojo)
            else TvButton("Crear y entrar", Icons.Filled.ArrowForward, modifier = Modifier.fillMaxWidth()) {
                if (name.isBlank()) { error = "Escribe tu nombre"; return@TvButton }
                busy = true; error = null
                scope.launch {
                    try { onLoggedIn(api.setup(name.trim(), pin)) }
                    catch (e: Exception) { error = "No se pudo crear: ${e.message}" }
                    finally { busy = false }
                }
            }
            error?.let { Spacer(Modifier.height(10.dp)); Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

/** Selector de los 5 temas, con una muestra de cada uno. */
@Composable
fun ThemePicker(selected: String, onPick: (TicoPalette) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScrollCompat(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Themes.all.forEach { t ->
            val on = t.id == selected
            Column(
                Modifier.width(170.dp).tvFocusable(RoundedCornerShape(8.dp)) { onPick(t) }
                    .background(t.bg)
                    .padding(10.dp),
            ) {
                Row(Modifier.fillMaxWidth().height(54.dp)) {
                    t.cards.take(4).forEach { c -> Box(Modifier.weight(1f).fillMaxHeight().padding(2.dp).background(c, RoundedCornerShape(3.dp))) }
                }
                Spacer(Modifier.height(8.dp))
                Box(Modifier.fillMaxWidth().height(22.dp).background(t.accent, RoundedCornerShape(4.dp)), Alignment.Center) {
                    Text(if (on) "En uso" else "Elegir", color = t.onAccent, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.height(8.dp))
                Text(t.name, color = t.fg, fontWeight = FontWeight.Bold, maxLines = 1)
                Text(t.description, color = t.muted, fontSize = 11.sp, maxLines = 2, lineHeight = 13.sp)
            }
        }
    }
}

@Composable
private fun Modifier.horizontalScrollCompat(): Modifier =
    this.then(Modifier.horizontalScroll(androidx.compose.foundation.rememberScrollState()))
