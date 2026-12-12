package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.Download
import cr.ticovibes.app.Downloads
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.MediaItem

/** Texto del estado de una descarga. */
fun Download.stateLabel(): String = when (state) {
    "queued" -> "En cola"
    "preparing" -> "Preparando en el servidor ${(progress * 100).toInt()}%"
    "downloading" -> "Descargando ${(progress * 100).toInt()}%"
    "done" -> "Descargado"
    else -> "Se reintentará sola" + (error?.let { " · $it" } ?: "")
}

fun qualityLabel(q: String) = when (q) { "original" -> "Original"; "audio" -> "Música"; else -> "${q}p" }

/** Botón Descargar para una película o episodio (o canción) con su estado. */
@Composable
fun DownloadButton(item: MediaItem, nav: Nav, modifier: Modifier = Modifier) {
    if (Device.isTv) return // en la tele no se descarga nada
    val d = Downloads.list.firstOrNull { it.id == item.id }
    when {
        d == null -> TvButton("Descargar", Icons.Filled.Download, primary = false, modifier = modifier) { nav.download(listOf(item)) }
        d.state == "error" -> TvButton("Reintentar descarga", Icons.Filled.Refresh, primary = false, modifier = modifier) { nav.download(listOf(item)) }
        d.isDone -> TvButton("Descargado", Icons.Filled.DownloadDone, primary = false, modifier = modifier) { nav.openDownloads() }
        else -> TvButton(d.stateLabel(), Icons.Filled.Downloading, primary = false, modifier = modifier) { nav.openDownloads() }
    }
}

/** Ícono pequeño para filas de episodios y canciones. */
@Composable
fun DownloadIcon(item: MediaItem, nav: Nav) {
    if (Device.isTv) return
    val d = Downloads.list.firstOrNull { it.id == item.id }
    val (icon, tint) = when {
        d == null -> Icons.Filled.Download to CR.Texto2
        d.state == "error" -> Icons.Filled.Refresh to CR.Texto2 // falló: se reintentará sola
        d.isDone -> Icons.Filled.DownloadDone to CR.Verde
        else -> Icons.Filled.Downloading to CR.Rojo
    }
    Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { if (d == null || d.state == "error") nav.download(listOf(item)) else nav.openDownloads() }.padding(8.dp)) {
        Icon(icon, "Descargar", tint = tint, modifier = Modifier.size(22.dp))
    }
}

/** Elegir calidad antes de bajar un video (más baja = ocupa menos espacio). */
@Composable
fun QualityDialog(count: Int, last: String, onPick: (String) -> Unit, onCancel: () -> Unit) {
    AlertDialog(
        onDismissRequest = onCancel,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text(if (count > 1) "Calidad para $count videos" else "Calidad de la descarga") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(
                    "original" to "Original (la mejor; ocupa más)",
                    "2160" to "4K (2160p)",
                    "1080" to "1080p (muy buena)",
                    "720" to "720p (buena, la mitad del espacio)",
                    "480" to "480p (para ahorrar espacio)",
                ).forEach { (q, label) ->
                    TvButton(label, if (q == last) Icons.Filled.Check else null, primary = q == last, modifier = Modifier.fillMaxWidth()) { onPick(q) }
                }
                Text("Los videos se descargan solo en la casa o por Tailscale.", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = {},
        dismissButton = { TvButton("Cancelar", null, primary = false, onClick = onCancel) },
    )
}

/** Pestaña Descargas: lo bajado, cuánto ocupa, espacio libre y borrar. */
@Composable
fun DownloadsTab(api: Api, nav: Nav, onPlay: (Download) -> Unit) {
    val list = Downloads.list.sortedByDescending { it.addedAt }
    val used = remember(list.map { it.state to it.bytes }) { Downloads.usedBytes() }
    val free = remember(list.size) { Downloads.freeBytes() }
    var confirmAll by remember { mutableStateOf(false) }
    if (confirmAll) AlertDialog(
        onDismissRequest = { confirmAll = false },
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("¿Borrar todas las descargas?") },
        confirmButton = { TvButton("Borrar todo", Icons.Filled.DeleteSweep) { confirmAll = false; Downloads.deleteAll() } },
        dismissButton = { TvButton("Cancelar", null, primary = false) { confirmAll = false } },
    )
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Descargas", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text("Usado ${formatSize(used)} · Libre ${formatSize(free)}", color = CR.Texto2)
            }
            if (list.isNotEmpty()) TvButton("Borrar todas las descargas", Icons.Filled.DeleteSweep, primary = false) { confirmAll = true }
        }
        // Descargas inteligentes (como Netflix): igual que en el iPhone.
        val ctx = androidx.compose.ui.platform.LocalContext.current
        var smart by remember { mutableStateOf(cr.ticovibes.app.data.Prefs(ctx).smartDownloads) }
        Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Descargas inteligentes")
                Text("Al terminar un episodio descargado, se borra y baja el siguiente.", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
            }
            Switch(smart, { smart = it; cr.ticovibes.app.data.Prefs(ctx).smartDownloads = it })
        }
        if (list.isEmpty()) {
            Box(Modifier.fillMaxSize().padding(24.dp), Alignment.Center) {
                Text("Todavía no has descargado nada. Busca el botón Descargar en una película, un episodio o un álbum.", color = CR.Texto2)
            }
            return
        }
        LazyColumn(contentPadding = PaddingValues(bottom = 32.dp)) {
            items(list, key = { it.id }) { d ->
                val o = d.item
                val sub = listOfNotNull(
                    o.optString("showName").ifBlank { null } ?: o.optString("artist").ifBlank { null } ?: o.optString("folder").ifBlank { null },
                    qualityLabel(d.quality),
                    d.bytes.takeIf { it > 0 }?.let { formatSize(it) },
                ).joinToString(" · ")
                Row(
                    Modifier.fillMaxWidth().padding(vertical = 3.dp)
                        .tvFocusable(RoundedCornerShape(8.dp), grow = 1.01f) { if (d.isDone) onPlay(d) }
                        .background(CR.AzulPanel).padding(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val poster = Downloads.posterFile(d.id).takeIf { it.exists() }?.let { "file://" + it.absolutePath }
                    Poster(d.title, poster, api, Modifier.size(if (d.isAudio) 48.dp else 40.dp, if (d.isAudio) 48.dp else 60.dp).clip(RoundedCornerShape(4.dp)),
                        if (d.isAudio) Icons.Filled.MusicNote else null)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(d.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(sub, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
                        Text(d.stateLabel(), style = MaterialTheme.typography.bodySmall,
                            color = when (d.state) { "done" -> CR.Verde; "error" -> CR.Texto2; else -> CR.Rojo })
                        if (d.state == "preparing" || d.state == "downloading") {
                            Spacer(Modifier.height(4.dp))
                            LinearProgressIndicator(progress = { d.progress }, color = CR.Rojo, trackColor = CR.AzulNoche, modifier = Modifier.fillMaxWidth().height(3.dp))
                        }
                    }
                    if (d.state == "error") {
                        Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { nav.retry(d) }.padding(8.dp)) { Icon(Icons.Filled.Refresh, "Reintentar") }
                    }
                    Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { Downloads.delete(d.id) }.padding(8.dp)) {
                        Icon(Icons.Filled.Delete, "Borrar", tint = CR.Texto2)
                    }
                }
            }
        }
    }
}

/** Aviso de versión nueva de la app, con "Instalar". */
@Composable
fun UpdateDialog(versionName: String, progress: Float?, error: String?, onInstall: () -> Unit, onLater: () -> Unit) {
    AlertDialog(
        onDismissRequest = onLater,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text("Hay una versión nueva de TicoVibes") },
        text = {
            Column {
                Text("Versión $versionName. Se instala encima de la actual; no se pierde nada.")
                if (progress != null) {
                    Spacer(Modifier.height(12.dp))
                    Text("Descargando ${(progress * 100).toInt()}%", color = CR.Texto2)
                    LinearProgressIndicator(progress = { progress }, color = CR.Rojo, trackColor = CR.AzulNoche, modifier = Modifier.fillMaxWidth().height(4.dp))
                }
                error?.let { Spacer(Modifier.height(8.dp)); Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = { if (progress == null) TvButton("Instalar", Icons.Filled.SystemUpdate, onClick = onInstall) },
        dismissButton = { TvButton("Después", null, primary = false, onClick = onLater) },
    )
}
