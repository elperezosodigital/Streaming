package cr.ticovibes.app.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.foundation.focusable
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.type
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.MediaItem
import kotlin.math.abs

/**
 * Hace que algo se pueda elegir con el dedo y con el control remoto:
 * al recibir el foco crece un poco y se marca con borde dorado (como el marco del escudo).
 */
fun Modifier.tvFocusable(
    shape: RoundedCornerShape = RoundedCornerShape(8.dp),
    grow: Float = 1.06f,
    onClick: () -> Unit,
): Modifier = composed {
    var focused by remember { mutableStateOf(false) }
    val s by animateFloatAsState(if (focused) grow else 1f, label = "focus")
    this
        .scale(s)
        .onFocusChanged { focused = it.isFocused }
        .border(if (focused) 3.dp else 0.dp, if (focused) CR.Dorado else Color.Transparent, shape)
        .clip(shape)
        .clickable(onClick = onClick)
}

fun colorFor(text: String): Color = CR.Tarjetas[abs(text.hashCode()) % CR.Tarjetas.size]

/** Póster: imagen del servidor si existe, o tarjeta de color con la inicial. */
@Composable
fun Poster(title: String, imageUrl: String?, api: Api, modifier: Modifier = Modifier, icon: ImageVector? = null) {
    val base = colorFor(title)
    Box(
        modifier.background(Brush.verticalGradient(listOf(base, base.copy(alpha = 0.55f).compositeOverDark()))),
        contentAlignment = Alignment.Center,
    ) {
        // La inicial (o el ícono) queda debajo: se ve si no hay imagen o mientras carga.
        if (icon != null) {
            Icon(icon, null, tint = Color.White.copy(alpha = 0.85f), modifier = Modifier.size(40.dp))
        } else {
            Text(
                title.trim().firstOrNull()?.uppercase() ?: "?",
                color = Color.White.copy(alpha = 0.9f),
                fontSize = 44.sp,
                fontWeight = FontWeight.Black,
            )
        }
        if (imageUrl != null) {
            val ctx = LocalContext.current
            val req = remember(imageUrl) {
                ImageRequest.Builder(ctx).data(imageUrl).crossfade(true).apply {
                    // La sesión solo va al servidor de TicoVibes (no a sitios de afuera como las portadas de podcasts).
                    if (!imageUrl.startsWith("http") || imageUrl.startsWith(api.baseUrl)) api.headers.forEach { (k, v) -> addHeader(k, v) }
                }.build()
            }
            AsyncImage(req, contentDescription = title, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
    }
}

private fun Color.compositeOverDark(): Color = Color(
    red = red * alpha + CR.AzulNoche.red * (1 - alpha),
    green = green * alpha + CR.AzulNoche.green * (1 - alpha),
    blue = blue * alpha + CR.AzulNoche.blue * (1 - alpha),
)

/** Tarjeta vertical (película o serie). */
@Composable
fun MediaCard(
    title: String,
    subtitle: String?,
    imageUrl: String?,
    api: Api,
    progress: Float = 0f,
    width: Dp = 150.dp,
    icon: ImageVector? = null,
    aspect: Float = 2f / 3f, // 1f para carátulas de álbum
    /** Insignias arriba del póster (4K, HDR, Dolby Vision, Atmos, Nuevo). */
    badges: List<String> = emptyList(),
    /** Botón ✕ (p. ej. «Quitar de Continuar viendo»). */
    onRemove: (() -> Unit)? = null,
    onClick: () -> Unit,
) {
    Column(Modifier.width(width).padding(6.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(aspect).tvFocusable(RoundedCornerShape(8.dp), onClick = onClick)) {
            Poster(title, imageUrl, api, Modifier.fillMaxSize(), icon)
            BadgeStrip(badges, Modifier.align(Alignment.BottomStart).padding(start = 5.dp, bottom = 8.dp))
            if (onRemove != null) Box(Modifier.align(Alignment.TopEnd).padding(4.dp).size(28.dp)
                .background(Color.Black.copy(alpha = 0.7f), RoundedCornerShape(4.dp)).clickable(onClick = onRemove), contentAlignment = Alignment.Center) {
                Text("✕", color = Color.White, fontWeight = FontWeight.Bold)
            }
            if (progress > 0f) {
                LinearProgressIndicator(
                    progress = { progress },
                    color = CR.Rojo,
                    trackColor = Color.Black.copy(alpha = 0.5f),
                    modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(4.dp),
                )
            }
        }
        Spacer(Modifier.height(6.dp))
        Text(title, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (subtitle != null) {
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Fila de lista (episodio o canción). */
@Composable
fun ListRow(
    title: String,
    subtitle: String?,
    leading: String?,
    progress: Float = 0f,
    watched: Boolean = false,
    trailing: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp)
            .tvFocusable(RoundedCornerShape(10.dp), grow = 1.02f, onClick = onClick)
            .background(CR.AzulPanel)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) {
            Text(leading, color = CR.Dorado, fontWeight = FontWeight.Bold, modifier = Modifier.width(56.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1)
            if (progress > 0f) {
                Spacer(Modifier.height(6.dp))
                LinearProgressIndicator(progress = { progress }, color = CR.Rojo, trackColor = CR.AzulNoche,
                    modifier = Modifier.fillMaxWidth().height(3.dp))
            }
        }
        if (watched) Text("  ✓", color = CR.Verde, fontWeight = FontWeight.Bold)
        trailing?.invoke()
    }
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.titleLarge,
        fontWeight = FontWeight.Bold,
        modifier = modifier.padding(start = 6.dp, top = 18.dp, bottom = 6.dp),
    )
}

fun formatTime(ms: Long): String {
    val s = ms / 1000
    val h = s / 3600; val m = (s % 3600) / 60; val sec = s % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, sec) else "%d:%02d".format(m, sec)
}

fun formatSize(bytes: Long): String = when {
    bytes >= 1L shl 30 -> "%.1f GB".format(bytes / (1L shl 30).toDouble())
    else -> "%.0f MB".format(bytes / (1L shl 20).toDouble())
}

fun MediaItem.episodeLabel(): String? =
    if (season != null && episode != null) "T%d·E%02d".format(season, episode)
    else episode?.let { "E%02d".format(it) }

/**
 * La barra de Radio, Explorar y Biblioteca y el mini reproductor se quedan a la vista mientras se baja,
 * y se esconden solo al llegar al fondo de la página (igual que en el iPhone). Al subir vuelven.
 * Se sabe que se llegó al fondo cuando la lista ya no puede bajar más y sobra desplazamiento hacia abajo.
 */
object BottomUi {
    var atBottom by mutableStateOf(false)
    /** Fire TV: la pestaña de arriba es de música (Música, En vivo o Buscar). Solo ahí se ve el mini reproductor. */
    var tvMusicTab by mutableStateOf(false)

    val scrollWatch = object : androidx.compose.ui.input.nestedscroll.NestedScrollConnection {
        override fun onPreScroll(available: androidx.compose.ui.geometry.Offset, source: androidx.compose.ui.input.nestedscroll.NestedScrollSource): androidx.compose.ui.geometry.Offset {
            if (available.y > 2f) atBottom = false // subiendo
            return androidx.compose.ui.geometry.Offset.Zero
        }
        override fun onPostScroll(consumed: androidx.compose.ui.geometry.Offset, available: androidx.compose.ui.geometry.Offset, source: androidx.compose.ui.input.nestedscroll.NestedScrollSource): androidx.compose.ui.geometry.Offset {
            // Solo listas verticales: lo que sobra hacia abajo quiere decir que ya no hay más página.
            if (available.y < -1f && kotlin.math.abs(available.x) < kotlin.math.abs(available.y)) atBottom = true
            return androidx.compose.ui.geometry.Offset.Zero
        }
    }
}

/**
 * Qué hacer cuando se toca la tecla de acción del teclado (Next / Ir / Listo / Buscar).
 * En Fire TV el teclado de pantalla completa siempre muestra «Next»: sin esto no se cerraba.
 * Cierra el teclado, pasa el foco al siguiente control (el botón de abajo) y luego corre [then].
 */
@Composable
fun closeKeyboard(then: () -> Unit = {}): androidx.compose.foundation.text.KeyboardActions {
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    val focus = androidx.compose.ui.platform.LocalFocusManager.current
    val view = androidx.compose.ui.platform.LocalView.current
    return androidx.compose.foundation.text.KeyboardActions(onAny = {
        keyboard?.hide()
        hideIme(view)
        if (!focus.moveFocus(androidx.compose.ui.focus.FocusDirection.Down)) focus.clearFocus(force = true)
        then()
    })
}

/**
 * Cierra el teclado con el sistema, no solo con Compose. En Fire TV el teclado de pantalla completa
 * se quedaba abierto (y Atrás no lo quitaba) cuando el campo que lo abrió desaparecía al cambiar de pantalla.
 */
fun hideIme(view: android.view.View) {
    val imm = view.context.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
    imm?.hideSoftInputFromWindow(view.windowToken, 0)
}

/**
 * En la tele, un cuadro de texto NO abre el teclado al pasarle por encima con las flechas: queda marcado
 * con borde y solo abre el teclado al apretar OK. Atrás o salir del cuadro lo vuelve a dejar así.
 * En celulares y tabletas no cambia nada.
 */
fun Modifier.tvTypeOnClick(): Modifier = if (!Device.isTv) this else composed {
    var editing by remember { mutableStateOf(false) }
    var focused by remember { mutableStateOf(false) }
    val outer = remember { androidx.compose.ui.focus.FocusRequester() }
    val inner = remember { androidx.compose.ui.focus.FocusRequester() }
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    LaunchedEffect(editing) { if (editing) { runCatching { inner.requestFocus() }; keyboard?.show() } }
    androidx.activity.compose.BackHandler(enabled = editing) { editing = false; runCatching { outer.requestFocus() } }
    this
        .onFocusChanged { focused = it.isFocused }
        .border(if (focused) 3.dp else 0.dp, if (focused) CR.Dorado else Color.Transparent, RoundedCornerShape(6.dp))
        .then(Modifier.onKeyEvent { e ->
            val ok = e.key == androidx.compose.ui.input.key.Key.DirectionCenter || e.key == androidx.compose.ui.input.key.Key.Enter ||
                e.key == androidx.compose.ui.input.key.Key.NumPadEnter
            if (!editing && ok && e.type == androidx.compose.ui.input.key.KeyEventType.KeyDown) { editing = true; true } else false
        })
        .focusRequester(outer)
        .focusable()
        .focusProperties { canFocus = editing }
        .focusRequester(inner)
        .onFocusChanged { if (editing && !it.hasFocus) editing = false }
}
