package cr.ticovibes.app.ui

import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.LiveTvActivity
import cr.ticovibes.app.MusicService
import cr.ticovibes.app.RadioVideoActivity
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.launch

/*
 * TV en vivo de Costa Rica (2026-12-12). Solo señales oficiales y gratis: la que cada canal publica en
 * su página (Quince UCR, Extra TV, Enlace, TV Sur…) o su canal de YouTube cuando está en vivo
 * (Teletica, Repretel, Multimedios, Trece…). Celular y tablet: pestaña «En vivo» dentro de TV (igual
 * que el iPhone). Fire TV: «En vivo» en la barra de arriba.
 */

/** Canales del servidor (vacío si la TV está apagada o el perfil es infantil). */
@Composable
fun rememberTvChannels(api: Api): List<Api.TvChannel>? {
    var list by remember(api.baseUrl, api.authHeader) { mutableStateOf<List<Api.TvChannel>?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader) { list = runCatching { api.tvChannels() }.getOrDefault(emptyList()) }
    return list
}

@Composable
fun LiveTvGrid(api: Api, channels: List<Api.TvChannel>, tv: Boolean, topPadding: Dp = 0.dp) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf<String?>(null) }
    val open: (Api.TvChannel) -> Unit = { c ->
        if (busy == null) { busy = c.id; scope.launch { openLiveTv(ctx, api, c); busy = null } }
    }
    val always = channels.filter { it.always }
    val youtube = channels.filter { !it.always }
    val side = if (tv) 28.dp else 6.dp
    LazyVerticalGrid(GridCells.Adaptive(if (tv) 200.dp else 110.dp), Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = side, end = side, top = topPadding, bottom = if (tv) 60.dp else 110.dp)) {
        if (tv) item(span = { GridItemSpan(maxLineSpan) }) {
            Text("TV en vivo", fontSize = 30.sp, fontWeight = FontWeight.Black, modifier = Modifier.padding(start = 6.dp, bottom = 8.dp))
        }
        for ((title, group) in listOf("Al aire siempre" to always, "Cuando transmiten" to youtube)) {
            if (group.isEmpty()) continue
            item(span = { GridItemSpan(maxLineSpan) }) {
                Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(start = 6.dp, top = 12.dp, bottom = 4.dp))
            }
            items(group.size) { i ->
                val c = group[i]
                Column(Modifier.padding(6.dp)) {
                    Box(Modifier.fillMaxWidth().aspectRatio(1f).tvFocusable(RoundedCornerShape(10.dp)) { open(c) }) {
                        Poster(c.name, c.logo, api, Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp)))
                        if (c.always) Text("EN VIVO", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = CR.Blanco,
                            modifier = Modifier.align(Alignment.TopStart).padding(6.dp).background(CR.Rojo, RoundedCornerShape(3.dp)).padding(horizontal = 5.dp, vertical = 1.dp))
                        if (busy == c.id) CircularProgressIndicator(color = CR.Dorado, modifier = Modifier.align(Alignment.Center).size(28.dp))
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(c.label, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(c.subtitle, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        item(span = { GridItemSpan(maxLineSpan) }) {
            Text("Señales oficiales y gratis de cada canal. Teletica y Repretel no transmiten su señal completa por internet: aquí salen cuando están en vivo en YouTube.",
                color = CR.Texto2, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 6.dp, top = 16.dp, end = 6.dp))
        }
    }
}

/** Abre el canal: su señal propia con ExoPlayer, o su transmisión de YouTube. Si no está al aire, avisa. */
suspend fun openLiveTv(ctx: Context, api: Api, c: Api.TvChannel) {
    val v = runCatching { api.tvLive(c.id) }.getOrNull()
    if (v == null || !v.live) {
        Toast.makeText(ctx, v?.reason ?: "No se pudo conectar con el servidor", Toast.LENGTH_LONG).show()
        return
    }
    runCatching { MusicService.player(ctx).pause() } // la música o la radio se pausan mientras se ve el canal
    when {
        v.type == "hls" && v.url != null -> ctx.startActivity(LiveTvActivity.intent(ctx, v.url, c.name))
        v.type == "youtube" && v.embed != null -> ctx.startActivity(RadioVideoActivity.intent(ctx, v.embed))
        else -> Toast.makeText(ctx, "${c.name} no está transmitiendo en este momento", Toast.LENGTH_LONG).show()
    }
}
