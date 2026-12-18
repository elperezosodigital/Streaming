package cr.ticovibes.app.ui

import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.graphics.Color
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
 * (Teletica, Repretel, Multimedios, Trece…). Van arriba de la radio en la pestaña «En vivo» (antes Radio):
 * celular y tablet igual que el iPhone; Fire TV en «En vivo» de la barra de arriba.
 */

/** Canales del servidor (vacío si la TV está apagada o el perfil es infantil). */
@Composable
fun rememberTvChannels(api: Api): List<Api.TvChannel>? {
    var list by remember(api.baseUrl, api.authHeader) { mutableStateOf<List<Api.TvChannel>?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader) { list = runCatching { api.tvChannels() }.getOrDefault(emptyList()) }
    return list
}

/** Canales de TV en filas, arriba de la radio en «En vivo» (celular, tablet y Fire TV). */
@Composable
fun LiveTvRows(api: Api, channels: List<Api.TvChannel>) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf<String?>(null) }
    val open: (Api.TvChannel) -> Unit = { c ->
        if (busy == null) { busy = c.id; scope.launch { openLiveTv(ctx, api, c); busy = null } }
    }
    val card = if (Device.isTv) 170.dp else 120.dp
    Column {
        if (channels.isNotEmpty()) Text("TV en vivo", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Black,
            modifier = Modifier.padding(start = 8.dp, top = 8.dp))
        for ((title, group) in listOf("Al aire siempre" to channels.filter { it.always }, "Cuando transmiten" to channels.filter { !it.always })) {
            if (group.isEmpty()) continue
            Text(title, style = MaterialTheme.typography.titleSmall, color = CR.Texto2, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(start = 8.dp, top = 10.dp))
            LazyRow(contentPadding = PaddingValues(horizontal = 2.dp)) {
                items(group, key = { it.id }) { c ->
                    Column(Modifier.width(card + 12.dp).padding(6.dp)) {
                        Box(Modifier.size(card).tvFocusable(RoundedCornerShape(10.dp)) { open(c) }) {
                            Poster(c.name, c.logo, api, Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp)))
                            if (c.always) Text("EN VIVO", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = Color.White,
                                modifier = Modifier.align(Alignment.TopStart).padding(6.dp).background(CR.Rojo, RoundedCornerShape(3.dp)).padding(horizontal = 5.dp, vertical = 1.dp))
                            if (busy == c.id) CircularProgressIndicator(color = CR.Dorado, modifier = Modifier.align(Alignment.Center).size(28.dp))
                        }
                        Spacer(Modifier.height(6.dp))
                        Text(c.label, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        // Con guía (XMLTV): qué pasa ahora y qué sigue; sin guía, lo de siempre.
                        val now = c.now
                        if (now != null) {
                            Text("Ahora: ${now.title}", style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            c.next?.let { Text("${hourOf(it.start)}: ${it.title}", style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                        } else Text(c.subtitle, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        if (channels.isNotEmpty()) Text("Señales oficiales y gratis de cada canal. Teletica y Repretel no transmiten su señal completa por internet: aquí salen cuando están en vivo en YouTube.",
            color = CR.Texto2, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 8.dp, top = 8.dp, end = 8.dp))
        // Canales TicoVibes 24/7, guía, ver varios, grabaciones y trivia (VideoTvUi.kt).
        LiveExtras(api, channels)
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
