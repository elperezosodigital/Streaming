package cr.ticovibes.app.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.launch

/** Last.fm y ListenBrainz: enviar lo que escucha esta persona (scrobbling). Igual que en el iPhone y la web. */
@Composable
fun ScrobbleSettings(api: Api) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var st by remember { mutableStateOf<Api.ScrobbleStatus?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var lbToken by remember { mutableStateOf("") }
    var link by remember { mutableStateOf<String?>(null) }
    fun act(f: suspend () -> Api.ScrobbleStatus) = scope.launch {
        runCatching { f() }.onSuccess { st = it; error = null; lbToken = "" }.onFailure { error = it.message }
    }
    LaunchedEffect(Unit) { runCatching { api.scrobble() }.onSuccess { st = it }.onFailure { error = "No se pudo revisar Last.fm: ${it.message}" } }
    val s = st
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Lo que escuche en TicoVibes (web, iPhone, Android o la tele) se anota en su perfil.", color = CR.Texto2)
        if (s == null) { if (error == null) Text("Revisando…", color = CR.Texto2) }
        else {
            when {
                s.lastfmConnected -> {
                    Text("✓ Last.fm: conectado como ${s.lastfmName ?: ""}", fontWeight = FontWeight.Bold)
                    TvButton("Desconectar Last.fm", Icons.Filled.LinkOff, primary = false) { act { api.scrobbleDisconnect("lastfm") } }
                }
                s.lastfmAvailable -> {
                    TvButton("Conectar con Last.fm", Icons.Filled.Link) {
                        scope.launch {
                            runCatching { api.lastfmConnect() }.onSuccess { url ->
                                link = url
                                runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                                runCatching { api.scrobble() }.onSuccess { st = it }
                            }.onFailure { error = it.message }
                        }
                    }
                    if (s.lastfmWaiting) {
                        link?.let { Text("Si no se abrió solo, abra en otro aparato: $it", color = CR.Texto2, style = MaterialTheme.typography.bodySmall) }
                        Text("Toque «Permitir» en Last.fm y después vuelva aquí.", color = CR.Texto2)
                        TvButton("Ya lo autoricé", Icons.Filled.Check, primary = false) { act { api.lastfmDone() } }
                    }
                }
                else -> Text("Last.fm: el administrador todavía no puso la clave de Last.fm en la web (Ajustes).", color = CR.Texto2)
            }
            if (s.lbConnected) {
                Text("✓ ListenBrainz: conectado como ${s.lbName ?: ""}", fontWeight = FontWeight.Bold)
                TvButton("Desconectar ListenBrainz", Icons.Filled.LinkOff, primary = false) { act { api.scrobbleDisconnect("listenbrainz") } }
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(lbToken, { lbToken = it.trim() }, label = { Text("Token de ListenBrainz") }, singleLine = true,
                        shape = RoundedCornerShape(6.dp), keyboardActions = closeKeyboard(), modifier = Modifier.weight(1f).tvTypeOnClick())
                    Spacer(Modifier.width(8.dp))
                    TvButton("Conectar", Icons.Filled.Link, primary = false) { if (lbToken.length >= 20) { act { api.listenbrainzSet(lbToken) } } else { error = "Ese no parece un token de ListenBrainz" } }
                }
                Text("El token está en listenbrainz.org → su perfil → «User token».", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            }
            if (s.sent > 0) Text("Canciones enviadas: ${s.sent}", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
    }
}
