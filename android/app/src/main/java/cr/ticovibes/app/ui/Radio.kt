package cr.ticovibes.app.ui

import android.content.Context
import android.net.Uri
import android.os.Bundle
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Radio
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import coil.compose.AsyncImage
import coil.request.ImageRequest
import cr.ticovibes.app.MusicService
import cr.ticovibes.app.PlayerActivity
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Station

/**
 * Radio en vivo: las emisoras que el administrador agregó en el servidor (en la web, ⚙ Radio).
 * Suenan con el mismo reproductor de la música, así siguen fuera de la app y en la pantalla de bloqueo.
 */
@Composable
fun RadioTab(api: Api) {
    val ctx = LocalContext.current
    var stations by remember { mutableStateOf<List<Station>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader) {
        runCatching { api.radio() }.onSuccess { stations = it; error = null }.onFailure { error = "No se pudieron cargar las emisoras" }
    }
    val list = stations
    when {
        error != null && list == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { Text(error!!, color = MaterialTheme.colorScheme.error) }
        list == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
        list.isEmpty() -> Box(Modifier.fillMaxSize().padding(24.dp), Alignment.Center) {
            Text("Todavía no hay emisoras. El administrador las agrega en la web, en la sección Radio.", color = CR.Texto2)
        }
        else -> LazyVerticalGrid(GridCells.Adaptive(150.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
            itemsIndexed(list, key = { _, s -> s.id }) { i, s -> StationCard(s, api) { playRadio(ctx, api, list, i) } }
        }
    }
}

@Composable
private fun StationCard(s: Station, api: Api, onClick: () -> Unit) {
    Column(Modifier.padding(6.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(1f).tvFocusable(RoundedCornerShape(8.dp), onClick = onClick)) {
            StationLogo(s, api, Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp)))
        }
        Spacer(Modifier.height(6.dp))
        Text(s.name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(s.tagline, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** Logo de la emisora sobre fondo blanco (casi todos son logos con transparencia). */
@Composable
fun StationLogo(s: Station, api: Api, modifier: Modifier = Modifier) = StationLogo(s.name, s.logo, api, modifier)

@Composable
fun StationLogo(name: String, logo: String?, api: Api, modifier: Modifier = Modifier) {
    Box(modifier.background(if (logo != null) Color.White else colorFor(name)), Alignment.Center) {
        Icon(Icons.Filled.Radio, null, tint = if (logo != null) Color.LightGray else Color.White.copy(alpha = 0.85f), modifier = Modifier.size(40.dp))
        if (logo != null) {
            val ctx = LocalContext.current
            val req = remember(logo) {
                ImageRequest.Builder(ctx).data(logo).crossfade(true).apply { api.headers.forEach { (k, v) -> addHeader(k, v) } }.build()
            }
            AsyncImage(req, contentDescription = name, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize().padding(12.dp))
        }
    }
}

/** Pone la lista de emisoras en el reproductor de música y abre "Reproduciendo". */
fun playRadio(ctx: Context, api: Api, stations: List<Station>, index: Int) {
    val p = MusicService.player(ctx)
    MusicService.refreshAuth(ctx)
    val items = stations.map { s ->
        MediaItem.Builder()
            .setMediaId("radio:" + s.id)
            .setUri(Uri.parse(s.stream))
            .setMediaMetadata(
                MediaMetadata.Builder().setTitle(s.name).setStation(s.name).setArtist(s.tagline)
                    .setExtras(Bundle().apply { putBoolean("radio", true); putString("logo", s.logo) })
                    .apply { s.logo?.let { setArtworkUri(Uri.parse(api.withToken(it))) } }
                    .build(),
            )
            .build()
    }
    p.shuffleModeEnabled = false
    p.repeatMode = androidx.media3.common.Player.REPEAT_MODE_ALL // "siguiente" en la última vuelve a la primera
    p.setMediaItems(items, index, 0L)
    p.prepare()
    p.play()
    MusicService.connect(ctx)
    ctx.startActivity(PlayerActivity.attachIntent(ctx))
}

/** ¿Lo que suena es radio? */
fun androidx.media3.common.Player.isRadio(): Boolean = currentMediaItem?.mediaMetadata?.extras?.getBoolean("radio") == true
