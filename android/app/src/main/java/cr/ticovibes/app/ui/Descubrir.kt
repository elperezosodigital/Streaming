package cr.ticovibes.app.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.media3.common.MediaItem as ExoItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.RecRow
import cr.ticovibes.app.data.Route
import cr.ticovibes.app.data.Show
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Netflix 2/3: calificar (No es para mí · Me gusta · ¡Me encanta!), tráileres y filas «Porque viste…».
 * Igual que el iPhone (Descubrir.swift). Las calificaciones y recomendaciones viven aquí para todas las pantallas.
 */
object Descubrir {
    val ratings = mutableStateMapOf<String, Int>()
    var recs by mutableStateOf<List<RecRow>>(emptyList())
    private var loadedFor: String? = null

    suspend fun load(api: Api, force: Boolean = false) {
        if (Route.away) return
        val who = api.baseUrl + api.authHeader
        if (!force && loadedFor == who) return
        loadedFor = who
        runCatching { api.ratings() }.onSuccess { ratings.clear(); ratings.putAll(it) }
        runCatching { api.recommendations() }.onSuccess { recs = it }
    }

    suspend fun rate(api: Api, id: String, value: Int) {
        val next = if (ratings[id] == value) 0 else value
        if (next == 0) ratings.remove(id) else ratings[id] = next
        runCatching { api.rate(id, next) }.onSuccess { ratings.clear(); ratings.putAll(it) }
        runCatching { api.recommendations() }.onSuccess { recs = it }
    }
}

/** Filas del servidor para la lista de títulos que se ve (Inicio, Series o Películas). */
internal fun recRows(byKey: Map<String, Title>): List<Pair<String, List<Title>>> =
    Descubrir.recs.map { r -> r.title to r.titles.mapNotNull { (type, id) -> byKey[(if (type == "show") "s:" else "m:") + id] } }
        .filter { it.second.size >= 3 }

/** Edad recomendada para mostrar junto al año: «Todo público», «13+». */
internal fun ageLabel(age: Int?): String? = age?.let { if (it == 0) "Todo público" else "$it+" }

@Composable
fun RateButtons(id: String, api: Api, compact: Boolean = false, tint: Color = Color.Unspecified) {
    if (Route.away) return
    val scope = rememberCoroutineScope()
    val v = Descubrir.ratings[id] ?: 0
    val opts = listOf(
        Triple(-1, if (v == -1) Icons.Filled.ThumbDown else Icons.Outlined.ThumbDown, "No es para mí"),
        Triple(1, if (v == 1) Icons.Filled.ThumbUp else Icons.Outlined.ThumbUp, "Me gusta"),
        Triple(2, Icons.Filled.Favorite, "¡Me encanta!"),
    )
    Row(horizontalArrangement = Arrangement.spacedBy(if (compact) 4.dp else 8.dp)) {
        opts.forEach { (value, icon, label) ->
            val on = v == value
            val c = if (on) CR.Rojo else if (tint != Color.Unspecified) tint else LocalContentColor.current
            Column(
                Modifier.clip(RoundedCornerShape(8.dp)).tvFocusable(RoundedCornerShape(8.dp)) { scope.launch { Descubrir.rate(api, id, value) } }
                    .semantics { contentDescription = label; selected = on }
                    .padding(horizontal = if (compact) 8.dp else 10.dp, vertical = 6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(if (value == 2 && !on) Icons.Filled.FavoriteBorder else icon, null, tint = c, modifier = Modifier.size(22.dp))
                if (!compact) Text(label, fontSize = 11.sp, color = c, maxLines = 1)
            }
        }
    }
}

/** Lo que hace falta para mostrar un tráiler: propio (archivo junto a la película) o de YouTube. */
data class TrailerRef(val id: String, val name: String, val local: Boolean, val youtube: String?) {
    companion object {
        fun of(m: MediaItem): TrailerRef? = if (m.trailerExt == null && m.trailerKey == null) null else TrailerRef(m.id, m.title, m.trailerExt != null, m.trailerKey)
        fun of(s: Show): TrailerRef? = s.trailerKey?.let { TrailerRef(s.id, s.name, false, it) }
        fun of(t: Title): TrailerRef? = t.movie?.let { of(it) } ?: t.show?.let { of(it) }
    }
}

/** Abre el tráiler: el propio en pantalla completa aquí mismo; el de YouTube en la app de YouTube (o el navegador). */
@Composable
fun rememberTrailerOpener(api: Api): (TrailerRef) -> Unit {
    val ctx = LocalContext.current
    var showing by remember { mutableStateOf<TrailerRef?>(null) }
    showing?.let { t ->
        Dialog(onDismissRequest = { showing = null }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            Box(Modifier.fillMaxSize().background(Color.Black)) {
                TrailerVideo(api.trailerUrl(t.id), muted = false, controls = true, onEnd = { showing = null }, modifier = Modifier.fillMaxSize())
                IconButton({ showing = null }, Modifier.align(Alignment.TopEnd).padding(12.dp)) { Icon(Icons.Filled.Close, "Cerrar", tint = Color.White) }
            }
        }
    }
    return { t ->
        if (t.local) showing = t
        else t.youtube?.let { k ->
            runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.youtube.com/watch?v=$k")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }
}

/** Video del tráiler con ExoPlayer (se suelta al salir de la pantalla). */
@Composable
fun TrailerVideo(url: String, muted: Boolean, controls: Boolean, onEnd: () -> Unit, modifier: Modifier = Modifier) {
    val ctx = LocalContext.current
    val player = remember(url) {
        ExoPlayer.Builder(ctx).build().apply {
            setMediaItem(ExoItem.fromUri(url))
            volume = if (muted) 0f else 1f
            playWhenReady = true
            prepare()
        }
    }
    LaunchedEffect(muted) { player.volume = if (muted) 0f else 1f }
    DisposableEffect(player) {
        val l = object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_ENDED) onEnd() }
            override fun onPlayerError(error: androidx.media3.common.PlaybackException) { onEnd() }
        }
        player.addListener(l)
        onDispose { player.removeListener(l); player.release() }
    }
    AndroidView({ c ->
        PlayerView(c).apply {
            this.player = player
            useController = controls
            resizeMode = if (controls) AspectRatioFrameLayout.RESIZE_MODE_FIT else AspectRatioFrameLayout.RESIZE_MODE_ZOOM
            isFocusable = controls
        }
    }, modifier)
}

/**
 * En la portada el tráiler propio se reproduce solo y sin sonido después de 3 segundos (como Netflix).
 * Al terminar vuelve la imagen. Botón para el sonido arriba a la derecha.
 */
@Composable
fun HeroTrailer(t: Title, api: Api, modifier: Modifier = Modifier) {
    val ref = remember(t.key) { TrailerRef.of(t)?.takeIf { it.local } } ?: return
    if (Route.away) return
    var playing by remember(t.key) { mutableStateOf(false) }
    var muted by remember(t.key) { mutableStateOf(true) }
    LaunchedEffect(t.key) { delay(3000); playing = true }
    if (!playing) return
    Box(modifier) {
        TrailerVideo(api.trailerUrl(ref.id), muted, controls = false, onEnd = { playing = false }, modifier = Modifier.fillMaxSize())
        Box(Modifier.align(Alignment.TopEnd).padding(12.dp).size(38.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.45f))
            .tvFocusable(CircleShape) { muted = !muted }, contentAlignment = Alignment.Center) {
            Icon(if (muted) Icons.AutoMirrored.Filled.VolumeOff else Icons.AutoMirrored.Filled.VolumeUp, if (muted) "Activar sonido" else "Silenciar", tint = Color.White, modifier = Modifier.size(20.dp))
        }
    }
}

/** Ícono del botón de tráiler. */
internal val TrailerIcon: ImageVector get() = Icons.Filled.Movie
