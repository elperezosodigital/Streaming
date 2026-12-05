package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Los 5 temas de TicoVibes (propuestas de identidad). Cada usuario elige el suyo en Ajustes.
 * accent = botones, raya de la pestaña elegida, barras de progreso; focus = borde con el control remoto.
 */
data class TicoPalette(
    val id: String,
    val name: String,
    val description: String,
    val bg: Color,
    val panel: Color,
    val fg: Color,
    val muted: Color,
    val accent: Color,
    val onAccent: Color,
    val focus: Color,
    val cards: List<Color>,
)

object Themes {
    val Carreta = TicoPalette(
        "carreta", "La rueda de carreta", "Rojo, naranja y madera, como las carretas de Sarchí",
        bg = Color(0xFF1C0D08), panel = Color(0xFF2A140C), fg = Color(0xFFFBE9D0), muted = Color(0xFFC9A98A),
        accent = Color(0xFFF2A541), onAccent = Color(0xFF3A0D06), focus = Color(0xFFF6E7C8),
        cards = listOf(0xFFC8102E, 0xFF1D4E9E, 0xFF8B5A2B, 0xFFF2A541, 0xFF5E3A1A, 0xFF9E0C22).map { Color(it) },
    )
    val Volcan = TicoPalette(
        "volcan", "Volcán al amanecer", "Azul noche, dorado y los colores de la bandera",
        bg = Color(0xFF0A1328), panel = Color(0xFF0F1D3D), fg = Color(0xFFE8EDF7), muted = Color(0xFF9FB0CF),
        accent = Color(0xFFCE1126), onAccent = Color(0xFFFFFFFF), focus = Color(0xFFF5A623),
        cards = listOf(0xFFCE1126, 0xFF002B7F, 0xFF3A4A6B, 0xFFF5A623, 0xFF14213D, 0xFF5A4A8A).map { Color(it) },
    )
    val Guaria = TicoPalette(
        "guaria", "Guaria Morada", "Morado y lila de la flor nacional, con verde hoja",
        bg = Color(0xFF160B1F), panel = Color(0xFF22112F), fg = Color(0xFFF1E6F8), muted = Color(0xFFB9A3C9),
        accent = Color(0xFF9B4FD1), onAccent = Color(0xFFFFFFFF), focus = Color(0xFFFFD166),
        cards = listOf(0xFF6B2C91, 0xFF2D6A4F, 0xFFC77DFF, 0xFF4A1F66, 0xFF8E44C4, 0xFF1B4332).map { Color(it) },
    )
    val Yiguirro = TicoPalette(
        "yiguirro", "El yigüirro que canta", "Café, crema y verde montaña, cálido y cercano",
        bg = Color(0xFF1D1A14), panel = Color(0xFF29241B), fg = Color(0xFFEFE4D0), muted = Color(0xFFB8A88C),
        accent = Color(0xFFD98E04), onAccent = Color(0xFF1D1A14), focus = Color(0xFFE8D5B5),
        cards = listOf(0xFF8C6239, 0xFF3E5C3A, 0xFFD98E04, 0xFF5B4630, 0xFF577553, 0xFF6E4B2A).map { Color(it) },
    )
    val Ola = TicoPalette(
        "ola", "La ola del Pacífico", "Turquesa, coral y atardecer de playa",
        bg = Color(0xFF06222C), panel = Color(0xFF0A3240), fg = Color(0xFFE6F6F8), muted = Color(0xFF94C3CC),
        accent = Color(0xFFFF6B6B), onAccent = Color(0xFFFFFFFF), focus = Color(0xFFFFD166),
        cards = listOf(0xFF0FA3B1, 0xFFFF6B6B, 0xFFFFD166, 0xFF0B5D6E, 0xFF073B4C, 0xFFE05A5A).map { Color(it) },
    )

    val all = listOf(Volcan, Carreta, Guaria, Yiguirro, Ola)
    fun byId(id: String?) = all.firstOrNull { it.id == id } ?: Volcan // el mismo predeterminado que la web

    /** Tema actual; al cambiarlo toda la app se vuelve a pintar. */
    var current by mutableStateOf(Volcan)
}

/** Colores del tema actual (los nombres viejos se mantienen para no tocar cada pantalla). */
object CR {
    val AzulNoche get() = Themes.current.bg      // fondo
    val AzulPanel get() = Themes.current.panel   // tarjetas y filas
    val Blanco get() = Themes.current.fg         // texto principal
    val Texto2 get() = Themes.current.muted      // texto secundario
    val Rojo get() = Themes.current.accent       // acento
    val OnAcento get() = Themes.current.onAccent // texto sobre el acento
    val Dorado get() = Themes.current.focus      // foco del control remoto
    val Tarjetas get() = Themes.current.cards
    val Verde = Color(0xFF52B788)                // "visto"
}

@Composable
fun TicoTheme(content: @Composable () -> Unit) {
    val t = Themes.current
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = t.accent, onPrimary = t.onAccent,
            secondary = t.focus, onSecondary = t.bg,
            background = t.bg, onBackground = t.fg,
            surface = t.panel, onSurface = t.fg,
            surfaceVariant = t.panel, onSurfaceVariant = t.muted,
            outline = t.muted,
            error = Color(0xFFFF8A80),
        ),
        content = content,
    )
}

/** Franja con los colores de la bandera (azul, blanco, rojo, blanco, azul). */
@Composable
fun FlagStripe(modifier: Modifier = Modifier, height: Dp = 6.dp) {
    val azul = Color(0xFF002B7F); val blanco = Color.White; val rojo = Color(0xFFCE1126)
    Column(modifier.fillMaxWidth()) {
        listOf(1f to azul, 1f to blanco, 2f to rojo, 1f to blanco, 1f to azul).forEach { (w, c) ->
            Box(Modifier.fillMaxWidth().height(height * w / 6f).background(c))
        }
    }
}
