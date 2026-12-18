package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.automirrored.filled.Backspace
import androidx.compose.material.icons.filled.Check
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import coil.compose.AsyncImage
import coil.request.ImageRequest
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
import androidx.compose.ui.draw.clip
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
import cr.ticovibes.app.data.NeedsCodeException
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
                        u.avatar?.let { a -> AsyncImage(api.baseUrl + a, u.name, Modifier.fillMaxSize(), contentScale = androidx.compose.ui.layout.ContentScale.Crop) }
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
        PinPad(
            user = u, api = api, busy = busy, error = error,
            onSubmit = { pinValue -> login(u, pinValue) },
            onCancel = { chosen = null; error = null },
        )
    }
}

/**
 * Pantalla de clave como la de HRE: fondo oscuro, una tarjeta centrada con el logo del tema
 * del usuario, "Ingrese su clave", círculos que se llenan y teclado 3x4 de teclas blancas.
 * Funciona con el dedo, con las flechas del control remoto y con sus teclas numéricas.
 */
@Composable
fun PinPad(user: UserProfile, api: Api, busy: Boolean, error: String?, onSubmit: (String) -> Unit, onCancel: () -> Unit) {
    val t = Themes.byId(user.theme)
    var pin by remember(user.id) { mutableStateOf("") }
    LaunchedEffect(error) { if (error != null) pin = "" }
    fun type(d: Char) { if (!busy && pin.length < 8) pin += d }
    fun back() { pin = pin.dropLast(1) }
    fun submit() { if (!busy && pin.isNotEmpty()) onSubmit(pin) }
    val firstKey = remember { FocusRequester() }
    LaunchedEffect(user.id) { runCatching { firstKey.requestFocus() } }
    androidx.activity.compose.BackHandler(onBack = onCancel)

    Box(
        Modifier.fillMaxSize()
            .background(Color(0xFF0B0D12))
            .onPreviewKeyEvent { e ->
                if (e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                val code = e.nativeKeyEvent.keyCode
                when (code) {
                    in android.view.KeyEvent.KEYCODE_0..android.view.KeyEvent.KEYCODE_9 -> { type('0' + (code - android.view.KeyEvent.KEYCODE_0)); true }
                    in android.view.KeyEvent.KEYCODE_NUMPAD_0..android.view.KeyEvent.KEYCODE_NUMPAD_9 -> { type('0' + (code - android.view.KeyEvent.KEYCODE_NUMPAD_0)); true }
                    android.view.KeyEvent.KEYCODE_DEL -> { back(); true }
                    android.view.KeyEvent.KEYCODE_NUMPAD_ENTER -> { submit(); true }
                    else -> false
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier
                .padding(16.dp)
                .widthIn(max = 380.dp)
                .fillMaxWidth()
                .background(Color(0xFF161A22), RoundedCornerShape(20.dp))
                .border(1.dp, Color(0xFF2A303C), RoundedCornerShape(20.dp))
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp, vertical = 22.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val ctx = androidx.compose.ui.platform.LocalContext.current
            val logo = remember(t.id) { ImageRequest.Builder(ctx).data("${api.baseUrl}/skins/${t.id}/logo.webp").crossfade(true).build() }
            AsyncImage(logo, "TicoVibes", Modifier.size(120.dp))
            Spacer(Modifier.height(4.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Avatar(user, api, 24.dp)
                Spacer(Modifier.width(8.dp))
                Text(user.name, color = Color(0xFF9AA3B2), fontSize = 13.sp)
            }
            Spacer(Modifier.height(10.dp))
            Text("Ingrese su clave", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(16.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                repeat(maxOf(6, pin.length)) { i ->
                    val filled = i < pin.length
                    Box(
                        Modifier.size(16.dp)
                            .border(2.dp, Color.White.copy(alpha = 0.85f), CircleShape)
                            .background(if (filled) Color.White else Color.Transparent, CircleShape)
                    )
                }
            }
            Box(Modifier.height(30.dp), Alignment.Center) {
                when {
                    busy -> CircularProgressIndicator(Modifier.size(20.dp), color = t.accent, strokeWidth = 2.dp)
                    error != null -> Text(error, color = Color(0xFFFF6B6B), fontSize = 13.sp)
                }
            }
            val keys = listOf("1", "2", "3", "4", "5", "6", "7", "8", "9", "ok", "0", "del")
            keys.chunked(3).forEach { row ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    row.forEach { k ->
                        val dark = k == "ok"
                        Box(
                            Modifier.weight(1f).height(60.dp)
                                .then(if (k == "1") Modifier.focusRequester(firstKey) else Modifier)
                                .tvFocusable(RoundedCornerShape(12.dp), grow = 1.06f) {
                                    when (k) { "ok" -> submit(); "del" -> back(); else -> type(k[0]) }
                                }
                                .background(if (dark) Color(0xFF2A303C) else Color.White),
                            Alignment.Center,
                        ) {
                            when (k) {
                                "ok" -> Icon(Icons.Filled.Check, "Entrar", tint = Color.White, modifier = Modifier.size(28.dp))
                                "del" -> Icon(Icons.AutoMirrored.Filled.Backspace, "Borrar", tint = Color(0xFF161A22), modifier = Modifier.size(26.dp))
                                else -> Text(k, color = Color(0xFF161A22), fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
            Spacer(Modifier.height(6.dp))
            Text("Desarrollado por El Perezoso Digital", color = Color(0xFF6B7280), fontSize = 11.sp)
        }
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
            OutlinedTextField(name, { name = it.take(30) }, label = { Text("Tu nombre") }, singleLine = true, keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
            Spacer(Modifier.height(10.dp))
            OutlinedTextField(pin, { pin = it.filter(Char::isDigit).take(8) }, label = { Text("PIN (opcional)") }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword), keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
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

/** Correo (o usuario, si todavía no tiene correo) y PIN. Ya no se muestra la lista de perfiles ni las fotos. */
@Composable
fun LoginFormScreen(api: Api, onLoggedIn: (Login) -> Unit, onChangeServer: () -> Unit) {
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    // El servidor pidió el código de dos pasos (al entrar desde fuera de casa).
    var askCode by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    // En la tele: entrar con un código que se aprueba desde el celular (sin escribir con el control).
    var withCode by remember { mutableStateOf(false) }
    if (withCode) { TvCodeLogin(api, onLoggedIn) { withCode = false }; return }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Spacer(Modifier.height(24.dp))
        if (Device.isTv) {
            TvButton("📺  Entrar con un código (desde el celular)", null, modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth()) { withCode = true }
            Spacer(Modifier.height(16.dp))
        }
        Text("Iniciar sesión", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
        Text("Escribe tu correo y tu PIN de TicoVibes. ¿Todavía no tienes correo en TicoVibes? Escribe tu nombre de usuario.", color = CR.Texto2)
        Spacer(Modifier.height(20.dp))
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth()) {
            OutlinedTextField(name, { name = it.take(120) }, label = { Text("Correo electrónico") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next), keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
            Spacer(Modifier.height(10.dp))
            OutlinedTextField(password, { password = it.take(64) }, label = { Text("PIN") }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done), keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
            if (askCode) {
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(code, { code = it.filter { c -> c.isDigit() || c == '-' }.take(9) }, label = { Text("Código de tu app autenticadora (o uno de respaldo)") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done), keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
            }
            Spacer(Modifier.height(18.dp))
            if (busy) CircularProgressIndicator(color = CR.Rojo)
            else TvButton("Entrar", Icons.Filled.ArrowForward, modifier = Modifier.fillMaxWidth()) {
                if (name.isBlank() || password.isEmpty()) { error = "Escribe tu correo y tu PIN"; return@TvButton }
                if (askCode && code.isBlank()) { error = "Escribe el código de tu app autenticadora"; return@TvButton }
                busy = true; error = null
                scope.launch {
                    try { onLoggedIn(api.loginByName(name.trim(), password, if (askCode) code.trim() else "")) }
                    catch (e: NeedsCodeException) { askCode = true; code = ""; error = e.message }
                    catch (e: AuthException) { error = "Correo o PIN incorrectos"; password = "" }
                    catch (e: Exception) { error = e.message ?: "No se pudo entrar" }
                    finally { busy = false }
                }
            }
            error?.let { Spacer(Modifier.height(10.dp)); Text(it, color = MaterialTheme.colorScheme.error) }
            Spacer(Modifier.height(16.dp))
            // Recuperar por correo se hace en la página web de TicoVibes (misma dirección del servidor).
            val context = androidx.compose.ui.platform.LocalContext.current
            TvButton("¿Olvidaste tu contraseña?", null, primary = false, modifier = Modifier.fillMaxWidth()) {
                runCatching { context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(api.baseUrl + "/"))) }
                    .onFailure { error = "Abre ${api.baseUrl} en el navegador para recuperarla" }
            }
            Spacer(Modifier.height(16.dp))
            TvButton("Cambiar servidor", Icons.Filled.Dns, primary = false, modifier = Modifier.fillMaxWidth(), onClick = onChangeServer)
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

/** Foto de perfil redonda, o la inicial sobre el color del usuario si no tiene. */
@Composable
fun Avatar(user: UserProfile, api: Api, size: androidx.compose.ui.unit.Dp) {
    Box(Modifier.size(size).clip(CircleShape).background(profileColor(user)), Alignment.Center) {
        Text(user.name.take(1).uppercase(), color = Color.White, fontWeight = FontWeight.Bold, fontSize = (size.value * 0.45f).sp)
        user.avatar?.let { a -> AsyncImage(api.avatarUrl(a), user.name, Modifier.fillMaxSize(), contentScale = androidx.compose.ui.layout.ContentScale.Crop) }
    }
}

/** Recorta al centro en cuadrado de 512 px y lo pasa a JPEG, como pide el servidor. */
fun cropAvatar(context: android.content.Context, uri: android.net.Uri): ByteArray {
    val src = context.contentResolver.openInputStream(uri)!!.use { android.graphics.BitmapFactory.decodeStream(it) }
        ?: throw Exception("No se pudo leer la imagen")
    val side = minOf(src.width, src.height)
    val square = android.graphics.Bitmap.createBitmap(src, (src.width - side) / 2, (src.height - side) / 2, side, side)
    val scaled = android.graphics.Bitmap.createScaledBitmap(square, 512, 512, true)
    return java.io.ByteArrayOutputStream().also { scaled.compress(android.graphics.Bitmap.CompressFormat.JPEG, 88, it) }.toByteArray()
}
