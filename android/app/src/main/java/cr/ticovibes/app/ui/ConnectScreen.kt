package cr.ticovibes.app.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.AuthException
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.launch

/** Primera pantalla: dirección del servidor de Windows y contraseña (si tiene). */
@Composable
fun ConnectScreen(prefs: Prefs, onConnected: () -> Unit) {
    var server by remember { mutableStateOf(prefs.server) }
    var password by remember { mutableStateOf(prefs.password) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    fun connect() {
        if (server.isBlank()) { error = "Escribe la dirección del servidor"; return }
        busy = true; error = null
        scope.launch {
            try {
                val api = Api(server, password)
                api.library()
                prefs.server = api.baseUrl
                prefs.password = password
                onConnected()
            } catch (e: AuthException) {
                error = "La contraseña no es correcta."
            } catch (e: Exception) {
                error = "No se pudo conectar con ${Api.normalize(server)}.\n" +
                    "Revisa que el servidor esté encendido y que estés en la misma red Wi-Fi."
            } finally {
                busy = false
            }
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(24.dp))
        Text("TicoVibes", style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.Black)
        Spacer(Modifier.height(8.dp))
        FlagStripe(Modifier.widthIn(max = 260.dp), height = 12.dp)
        Spacer(Modifier.height(8.dp))
        Text("¡Pura vida! Conéctate a tu servidor.", color = CR.Texto2)
        Spacer(Modifier.height(28.dp))

        Column(Modifier.widthIn(max = 480.dp).fillMaxWidth()) {
            OutlinedTextField(
                value = server,
                onValueChange = { server = it },
                label = { Text("Dirección del servidor") },
                placeholder = { Text("192.168.1.50:8080") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                "Es la IP de la computadora con Windows. Si no pones puerto se usa 8080.",
                style = MaterialTheme.typography.bodySmall, color = CR.Texto2,
                modifier = Modifier.padding(top = 4.dp, bottom = 14.dp),
            )
            OutlinedTextField(
                value = password,
                onValueChange = { password = it },
                label = { Text("Contraseña (si el servidor tiene)") },
                singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(20.dp))
            Button(
                onClick = { connect() },
                enabled = !busy,
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.fillMaxWidth().height(52.dp),
            ) {
                if (busy) CircularProgressIndicator(Modifier.size(22.dp), color = CR.Blanco, strokeWidth = 2.dp)
                else Text("Conectar", fontWeight = FontWeight.Bold)
            }
            error?.let {
                Spacer(Modifier.height(14.dp))
                Text(it, color = MaterialTheme.colorScheme.error)
            }
        }
    }
}
