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
import androidx.compose.material.icons.filled.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.graphics.Brush
import kotlinx.coroutines.launch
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
import cr.ticovibes.app.RadioVideoActivity
import android.widget.Toast
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Station

/**
 * Radio en vivo: Favoritas, Escuchadas recientemente, Por país y Destacadas, con su buscador.
 * Costa Rica es la lista de la casa (la arma el administrador en la web); los otros países salen de
 * Radio Browser a través del servidor. Suenan con el mismo reproductor de la música.
 */
@Composable
fun RadioTab(api: Api) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var mine by remember { mutableStateOf(Api.MyRadio(emptyList(), emptyList())) }
    var featured by remember { mutableStateOf<List<Station>>(emptyList()) }
    var countries by remember { mutableStateOf<List<Api.Country>>(emptyList()) }
    var loaded by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var q by rememberSaveable { mutableStateOf("") }
    var found by remember { mutableStateOf<List<Station>?>(null) }
    var country by rememberSaveable { mutableStateOf<String?>(null) }
    // Canales de TV en vivo: van arriba (la sección ahora se llama «En vivo»). Vacío si están apagados.
    val channels = rememberTvChannels(api).orEmpty()
    var countryList by remember { mutableStateOf<List<Station>?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader) {
        runCatching {
            mine = api.myRadio()
            featured = api.radioFeatured()
            countries = api.radioCountries()
        }.onSuccess { loaded = true; error = null }.onFailure { error = "No se pudieron cargar las emisoras" }
    }
    LaunchedEffect(q) {
        found = null
        if (q.isBlank()) return@LaunchedEffect
        kotlinx.coroutines.delay(350)
        found = runCatching { api.radioFind(q.trim()) }.getOrDefault(emptyList())
    }
    LaunchedEffect(country) {
        countryList = null
        val c = country ?: return@LaunchedEffect
        countryList = runCatching { api.radioCountry(c) }.getOrDefault(emptyList())
    }
    androidx.activity.compose.BackHandler(enabled = country != null) { country = null }
    val favIds = mine.favorites.map { it.id }.toSet()
    val toggle: (Station) -> Unit = { s -> scope.launch { runCatching { api.favoriteStation(s.id, !favIds.contains(s.id)) }.onSuccess { mine = it } } }
    val played: (Station) -> Unit = { s -> scope.launch { api.stationPlayed(s.id); runCatching { mine = api.myRadio() } } }
    // Solo en la tele (Fire TV): una emisora que está transmitiendo video se ve en vez de solo oírse.
    // En celular y tablet no hay video (Hernan, 2026-12-12): suena el audio como siempre.
    val play: (List<Station>, Int) -> Unit = { list, i ->
        val s = list[i]
        if (Device.isTv && s.video) scope.launch { if (!openRadioVideo(ctx, api, s, quiet = true)) playRadio(ctx, api, list, i) }
        else playRadio(ctx, api, list, i)
        played(s)
    }
    val video: (Station) -> Unit = { s -> scope.launch { if (openRadioVideo(ctx, api, s, quiet = false)) played(s) } }

    Column(Modifier.fillMaxSize()) {
        OutlinedTextField(q, { q = it }, placeholder = { Text("Buscar emisora de radio") }, singleLine = true, keyboardActions = closeKeyboard(),
            leadingIcon = { Icon(Icons.Filled.Search, null) },
            trailingIcon = { if (q.isNotEmpty()) IconButton({ q = "" }) { Icon(Icons.Filled.Close, "Borrar") } },
            shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp).tvTypeOnClick())
        val c = country
        when {
            q.isNotBlank() -> {
                val list = found
                if (list == null) Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
                else if (list.isEmpty()) Text("Ninguna emisora coincide.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
                else StationGrid(list, api, favIds, toggle, play, video)
            }
            c != null -> {
                Row(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { country = null }.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Filled.ChevronLeft, null)
                    Text(countries.firstOrNull { it.code == c }?.name ?: c, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                }
                val list = countryList
                if (list == null) Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
                else if (list.isEmpty()) Text("No se pudieron traer las emisoras de este país.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
                else StationGrid(list, api, favIds, toggle, play, video)
            }
            error != null && !loaded && channels.isEmpty() -> Box(Modifier.fillMaxSize(), Alignment.Center) { Text(error!!, color = MaterialTheme.colorScheme.error) }
            !loaded && channels.isEmpty() -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
                // TV en vivo, canales 24/7, guía y trivia (también sin canales de TV: los 24/7 y la trivia son de la biblioteca).
                item { LiveTvRows(api, channels) }
                if (loaded) item { Text("Radio", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Black,
                    modifier = Modifier.padding(start = 8.dp, top = 22.dp)) }
                if (loaded) {
                item { StationRow("Favoritas", mine.favorites, api, favIds, toggle, play, video, "Toque el corazón de una emisora para tenerla aquí.") }
                item { StationRow("Escuchadas recientemente", mine.recent, api, favIds, toggle, play, video, "Aquí aparecen las emisoras que escuche.") }
                if (countries.isNotEmpty()) item {
                    SectionTitle("Por país")
                    LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                        items(countries, key = { it.code }) { k ->
                            Box(Modifier.padding(6.dp).width(150.dp).height(76.dp)
                                .tvFocusable(RoundedCornerShape(8.dp)) { country = k.code }
                                .background(Brush.linearGradient(listOf(colorFor(k.name), CR.AzulPanel))).padding(10.dp),
                                contentAlignment = Alignment.BottomStart) {
                                Text(k.name, fontWeight = FontWeight.Bold, maxLines = 2)
                            }
                        }
                    }
                }
                item { StationRow("Destacadas", featured, api, favIds, toggle, play, video, null) }
                }
            }
        }
    }
}

@Composable
private fun StationRow(title: String, list: List<Station>, api: Api, favs: Set<String>, onFav: (Station) -> Unit,
                       play: (List<Station>, Int) -> Unit, video: (Station) -> Unit, empty: String?) {
    SectionTitle(title)
    if (list.isEmpty()) { if (empty != null) Text(empty, color = CR.Texto2, modifier = Modifier.padding(horizontal = 8.dp)); return }
    LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
        itemsIndexed(list, key = { _, s -> title + s.id }) { i, s ->
            Box(Modifier.width(150.dp)) { StationCard(s, api, favs.contains(s.id), { onFav(s) }, { video(s) }) { play(list, i) } }
        }
    }
}

@Composable
private fun StationGrid(list: List<Station>, api: Api, favs: Set<String>, onFav: (Station) -> Unit, play: (List<Station>, Int) -> Unit,
                        video: (Station) -> Unit) {
    LazyVerticalGrid(GridCells.Adaptive(150.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        itemsIndexed(list, key = { _, s -> s.id }) { i, s -> StationCard(s, api, favs.contains(s.id), { onFav(s) }, { video(s) }) { play(list, i) } }
    }
}

@Composable
private fun StationCard(s: Station, api: Api, fav: Boolean, onFav: () -> Unit, onVideo: () -> Unit, onClick: () -> Unit) {
    Column(Modifier.padding(6.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(1f)) {
            Box(Modifier.fillMaxSize().tvFocusable(RoundedCornerShape(8.dp), onClick = onClick)) {
                StationLogo(s, api, Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp)))
            }
            // Corazón: favorita de este usuario (no abre la emisora).
            Box(Modifier.align(Alignment.TopEnd).padding(6.dp).size(34.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f))
                .tvFocusable(RoundedCornerShape(17.dp), onClick = onFav), Alignment.Center) {
                Icon(if (fav) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder, if (fav) "Quitar de favoritas" else "Agregar a favoritas",
                    tint = if (fav) Color(0xFFFF5A5F) else Color.White, modifier = Modifier.size(18.dp))
            }
            // «Video» (solo en la tele): la emisora también transmite en video (se ve si está en vivo en ese momento).
            if (s.video && Device.isTv) Row(Modifier.align(Alignment.BottomStart).padding(6.dp).clip(RoundedCornerShape(6.dp))
                .background(Color.Black.copy(alpha = 0.7f)).tvFocusable(RoundedCornerShape(6.dp), onClick = onVideo)
                .padding(horizontal = 8.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Videocam, null, tint = Color.White, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("Video", color = Color.White, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
            }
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

/** Una emisora lista para el reproductor (también la usa Android Auto). */
fun radioMediaItem(api: Api, s: Station): MediaItem = MediaItem.Builder()
    .setMediaId("radio:" + s.id)
    .setUri(Uri.parse(s.stream))
    .setMediaMetadata(
        MediaMetadata.Builder().setTitle(s.name).setStation(s.name).setArtist(s.tagline)
            .setIsBrowsable(false).setIsPlayable(true)
            .setExtras(Bundle().apply { putBoolean("radio", true); putString("logo", s.logo) })
            .apply { s.logo?.let { setArtworkUri(Uri.parse(api.withToken(it))) } }
            .build(),
    )
    .build()

/** Pone la lista de emisoras en el reproductor de música y abre "Reproduciendo". */
fun playRadio(ctx: Context, api: Api, stations: List<Station>, index: Int) {
    val p = MusicService.player(ctx)
    MusicService.refreshAuth(ctx)
    val items = stations.map { radioMediaItem(api, it) }
    MusicService.endlessPool = null
    p.shuffleModeEnabled = false
    p.repeatMode = androidx.media3.common.Player.REPEAT_MODE_ALL // "siguiente" en la última vuelve a la primera
    p.setMediaItems(items, index, 0L)
    cr.ticovibes.app.Widgets.recordPlayer(ctx, items, index) // widget «Seguir escuchando»
    p.prepare()
    p.play()
    MusicService.connect(ctx)
    ctx.startActivity(PlayerActivity.attachIntent(ctx))
}

/**
 * Abre el video en vivo de la emisora, si en este momento está transmitiendo. Pausa la música o la
 * radio que estuviera sonando. Devuelve false si no hay video ahora (quiet = sin aviso en pantalla).
 */
suspend fun openRadioVideo(ctx: Context, api: Api, s: Station, quiet: Boolean): Boolean {
    val v = runCatching { api.radioVideo(s.id) }.getOrNull()
    val embed = v?.embed
    if (v == null || !v.live || embed == null) {
        val why = v?.reason ?: "No se pudo revisar el video de la emisora"
        Toast.makeText(ctx, if (quiet) "$why. Suena el audio." else why, Toast.LENGTH_LONG).show()
        return false
    }
    runCatching { MusicService.player(ctx).pause() }
    ctx.startActivity(RadioVideoActivity.intent(ctx, embed))
    return true
}

/** ¿Lo que suena es radio? */
fun androidx.media3.common.Player.isRadio(): Boolean = currentMediaItem?.mediaMetadata?.extras?.getBoolean("radio") == true
