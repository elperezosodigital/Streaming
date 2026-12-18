package cr.ticovibes.app.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.background
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.FormatQuote
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.media3.common.Player
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.delay

/** Letras guardadas en memoria mientras la app está abierta (igual que LyricsStore en el iPhone). */
object LyricsCache {
    /** id -> letra; un id guardado con null = ya se sabe que no tiene. */
    val cache = mutableStateMapOf<String, Api.Lyrics?>()
    val loading = mutableStateListOf<String>()

    fun missing(id: String) = cache.containsKey(id) && cache[id] == null

    suspend fun load(api: Api, id: String) {
        if (cache.containsKey(id) || id in loading) return
        loading += id
        try {
            val l = api.lyrics(id)
            cache[id] = l?.takeIf { it.synced.isNotEmpty() || !it.plain.isNullOrBlank() }
        } catch (_: Exception) {
            // Sin conexión: se vuelve a intentar la próxima vez.
        } finally {
            loading -= id
        }
    }
}

/**
 * La letra a pantalla completa en el celular, como Apple Music: letras grandes y gruesas a la izquierda,
 * la línea que suena se ilumina palabra por palabra y sube sola; las demás quedan tenues y un poco borrosas.
 * Tocar una línea salta a ese momento. Si se desliza con el dedo, deja de seguir la canción unos segundos.
 */
@Composable
fun PhoneLyrics(player: Player, api: Api, id: String, modifier: Modifier = Modifier) {
    LaunchedEffect(id) { LyricsCache.load(api, id) }
    val l = LyricsCache.cache[id]
    Box(modifier) {
        when {
            l != null && l.synced.isNotEmpty() -> SyncedLyrics(player, l, id)
            l != null -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(vertical = 24.dp)) {
                if (cr.ticovibes.app.LyricsExtras.mode == null) {
                    Text(l.plain ?: "", fontSize = 26.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold, color = Color.White.copy(alpha = 0.85f))
                } else {
                    // Con traducción o pronunciación: cada línea con lo suyo debajo.
                    (l.plain ?: "").split("\n").forEachIndexed { i, line ->
                        Text(line, fontSize = 24.sp, lineHeight = 30.sp, fontWeight = FontWeight.Bold, color = Color.White.copy(alpha = 0.85f))
                        cr.ticovibes.app.LyricsExtras.sub(id, i, line)?.let {
                            Text(it, fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold, color = CR.Rojo, modifier = Modifier.padding(bottom = 6.dp))
                        }
                    }
                }
                Text("Letra sin tiempos · ${l.source ?: ""}", fontSize = 12.sp, color = Color.White.copy(alpha = 0.45f), modifier = Modifier.padding(top = 18.dp))
            }
            id in LyricsCache.loading -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = Color.White)
            else -> Column(Modifier.align(Alignment.Center).padding(horizontal = 30.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(Icons.Filled.FormatQuote, null, Modifier.size(44.dp), tint = Color.White.copy(alpha = 0.6f))
                Spacer(Modifier.height(10.dp))
                Text("Esta canción no tiene letra todavía.", fontWeight = FontWeight.Bold, color = Color.White.copy(alpha = 0.6f))
                Text("Ponga un archivo .lrc con el mismo nombre junto a la canción y aparecerá aquí.",
                    fontSize = 13.sp, textAlign = TextAlign.Center, color = Color.White.copy(alpha = 0.6f))
            }
        }
    }
}

@Composable
private fun SyncedLyrics(player: Player, l: Api.Lyrics, songId: String) {
    val lines = l.synced
    // Cada 50 ms: así el relleno de las palabras se ve suave.
    var position by remember { mutableLongStateOf(player.currentPosition) }
    // El reproductor (MediaController) no siempre avanza su posición entre avisos: si se queda quieta mientras
    // suena, se calcula con el reloj. Sin esto la letra se llena de golpe, renglón por renglón, y no palabra por palabra.
    LaunchedEffect(player) {
        var lastRaw = -1L
        var lastAt = 0L
        while (true) {
            val raw = player.currentPosition
            val now = android.os.SystemClock.elapsedRealtime()
            if (raw != lastRaw) { lastRaw = raw; lastAt = now; position = raw }
            else if (player.isPlaying) position = raw + ((now - lastAt) * player.playbackParameters.speed).toLong().coerceAtMost(2000)
            else position = raw
            delay(50)
        }
    }
    val started = (lines.firstOrNull()?.t ?: 0L) <= position
    val cur = (lines.indexOfLast { it.t <= position }).coerceAtLeast(0)
    val intro = (lines.firstOrNull()?.t ?: 0L) > 4000L
    val offset = if (intro) 1 else 0 // los puntos de la intro ocupan el primer lugar de la lista

    val state = rememberLazyListState()
    val dragging by state.interactionSource.collectIsDraggedAsState()
    var userScrolledAt by remember { mutableLongStateOf(0L) }
    LaunchedEffect(dragging) { if (dragging) userScrolledAt = System.currentTimeMillis() }
    LaunchedEffect(Unit) { state.scrollToItem((cur + offset - 1).coerceAtLeast(0)) }
    LaunchedEffect(cur, started) {
        if (System.currentTimeMillis() - userScrolledAt < 3000 || dragging) return@LaunchedEffect
        runCatching { state.animateScrollToItem((cur + offset - 1).coerceAtLeast(0)) }
    }

    LazyColumn(
        state = state,
        contentPadding = PaddingValues(top = 30.dp, bottom = 320.dp),
        modifier = Modifier.fillMaxSize()
            // Se desvanece arriba y abajo, como en Apple Music.
            .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
            .drawWithContent {
                drawContent()
                drawRect(Brush.verticalGradient(0f to Color.Transparent, 0.08f to Color.Black, 0.85f to Color.Black, 1f to Color.Transparent),
                    blendMode = BlendMode.DstIn)
            },
    ) {
        if (intro) item(key = "intro") { Dots(if (started) 1f else position.toFloat() / lines.first().t) }
        itemsIndexed(lines, key = { i, x -> "$i:${x.t}" }) { i, line ->
            val phase = when { !started -> 1; i == cur -> 0; i < cur -> -1; else -> 1 }
            val next = lines.getOrNull(i + 1)?.t
            val scale by animateFloatAsState(if (phase == 0) 1f else 0.97f, label = "escala")
            Box(
                Modifier.fillMaxWidth()
                    .clickable { player.seekTo(line.t + 10); player.play() }
                    .padding(vertical = 13.dp)
                    .graphicsLayer { scaleX = scale; scaleY = scale; transformOrigin = TransformOrigin(0f, 0.5f) }
                    .blur(if (phase == 0) 0.dp else (minOf(2.2f, kotlin.math.abs(i - cur) * 0.6f)).dp),
            ) {
                if (line.text.isBlank()) {
                    // Parte sin canto (solo música): tres puntos que se van llenando.
                    Dots(when (phase) {
                        0 -> ((position - line.t).toFloat() / ((next ?: (line.t + 4000)) - line.t).coerceAtLeast(1)).coerceIn(0f, 1f)
                        -1 -> 1f
                        else -> 0f
                    })
                } else Column {
                if (phase == 0) {
                    val k = filledChars(line, next, position)
                    Text(buildAnnotatedString {
                        withStyle(SpanStyle(color = Color.White)) { append(line.text.take(k)) }
                        withStyle(SpanStyle(color = Color.White.copy(alpha = 0.35f))) { append(line.text.drop(k)) }
                    }, fontSize = 30.sp, lineHeight = 36.sp, fontWeight = FontWeight.ExtraBold)
                } else {
                    Text(line.text, fontSize = 30.sp, lineHeight = 36.sp, fontWeight = FontWeight.ExtraBold,
                        color = Color.White.copy(alpha = if (phase < 0) 0.4f else 0.3f))
                }
                // La traducción o la pronunciación de la línea (si se pidió).
                cr.ticovibes.app.LyricsExtras.sub(songId, i, line.text)?.let {
                    Text(it, fontSize = 19.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold,
                        color = CR.Rojo.copy(alpha = if (phase == 0) 1f else 0.6f), modifier = Modifier.padding(top = 4.dp))
                }
                }
            }
        }
        item(key = "fuente") {
            Text((if (l.source == "archivo") "Letra de su archivo .lrc" else "Letra: ${l.source ?: ""}") +
                when (l.wordsFrom) { "estimado" -> " · palabras con tiempo aproximado"; "whisper" -> " · palabras medidas con whisper"; else -> "" },
                fontSize = 12.sp, color = Color.White.copy(alpha = 0.45f), modifier = Modifier.padding(top = 20.dp))
        }
    }
}

/** Los "• • •" de Apple Music en las partes sin letra. */
@Composable
private fun Dots(progress: Float) {
    Row(Modifier.padding(vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        repeat(3) { i ->
            Box(Modifier.size(12.dp).clip(CircleShape).background(Color.White.copy(alpha = if (progress * 3 > i + 0.5f) 1f else 0.3f)))
        }
    }
}
