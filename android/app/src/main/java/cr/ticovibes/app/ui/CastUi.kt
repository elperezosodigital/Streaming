package cr.ticovibes.app.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.Cast

/** Botón para mandar la música a un Chromecast o Google TV (como AirPlay en el iPhone). */
@Composable
fun CastButton() {
    val ctx = LocalContext.current
    LaunchedEffect(Unit) { Cast.init(ctx) }
    if (!Cast.available) return
    var open by remember { mutableStateOf(false) }
    val on = Cast.deviceName != null
    Box(Modifier.size(48.dp).tvFocusable(CircleShape, grow = 1.12f) { open = true }, Alignment.Center) {
        Icon(if (on) Icons.Filled.CastConnected else Icons.Filled.Cast, "Mandar a un Chromecast", Modifier.size(26.dp), tint = if (on) CR.Rojo else CR.Texto2)
    }
    if (open) {
        DisposableEffect(Unit) {
            Cast.startDiscovery(ctx)
            onDispose { Cast.stopDiscovery(ctx) }
        }
        AlertDialog(
            onDismissRequest = { open = false },
            containerColor = CR.AzulPanel,
            shape = RoundedCornerShape(8.dp),
            title = { Text("Escuchar en") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    TvButton("Este teléfono", Icons.Filled.PhoneAndroid, primary = !on, modifier = Modifier.fillMaxWidth()) {
                        Cast.disconnect(); open = false
                    }
                    Cast.routes.forEach { r ->
                        TvButton(r.name, Icons.Filled.Speaker, primary = Cast.deviceName == r.name, modifier = Modifier.fillMaxWidth()) {
                            Cast.select(ctx, r); open = false
                        }
                    }
                    if (Cast.routes.isEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), color = CR.Rojo, strokeWidth = 2.dp)
                        Spacer(Modifier.width(10.dp))
                        Text("Buscando Chromecast y Google TV en la red de la casa…", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = { TextButton({ open = false }) { Text("Listo") } },
        )
    }
}
