package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** Colores de la bandera, el escudo y los símbolos nacionales de Costa Rica. */
object CR {
    val Azul = Color(0xFF002B7F)       // franjas azules de la bandera
    val AzulNoche = Color(0xFF00143D)  // fondo
    val AzulPanel = Color(0xFF0A2560)
    val Rojo = Color(0xFFCE1126)       // franja roja
    val Blanco = Color(0xFFFFFFFF)
    val Dorado = Color(0xFFE8B020)     // marco y estrellas del escudo
    val Verde = Color(0xFF2E7D32)      // volcanes y valles del escudo
    val Mar = Color(0xFF1E88C8)        // los dos océanos del escudo
    val Guaria = Color(0xFF8E3FA0)     // guaria morada, flor nacional
    val Yiguirro = Color(0xFF8D6E4F)   // yigüirro, ave nacional
    val Texto2 = Color(0xFFB8C4DE)

    /** Colores para las tarjetas sin póster. */
    val Tarjetas = listOf(Azul, Rojo, Verde, Mar, Guaria, Yiguirro, Color(0xFF00695C), Color(0xFFB8471C))
}

private val colors = darkColorScheme(
    primary = CR.Rojo,
    onPrimary = CR.Blanco,
    secondary = CR.Dorado,
    onSecondary = CR.AzulNoche,
    background = CR.AzulNoche,
    onBackground = CR.Blanco,
    surface = CR.AzulPanel,
    onSurface = CR.Blanco,
    surfaceVariant = CR.Azul,
    onSurfaceVariant = CR.Texto2,
    error = Color(0xFFFF8A80),
)

@Composable
fun TicoTheme(content: @Composable () -> Unit) = MaterialTheme(colorScheme = colors, content = content)

/** Franja con los colores de la bandera (azul, blanco, rojo, blanco, azul). */
@Composable
fun FlagStripe(modifier: Modifier = Modifier, height: Dp = 6.dp) {
    Column(modifier.fillMaxWidth()) {
        listOf(1f to CR.Azul, 1f to CR.Blanco, 2f to CR.Rojo, 1f to CR.Blanco, 1f to CR.Azul).forEach { (w, c) ->
            Box(Modifier.fillMaxWidth().height(height * w / 6f).background(c))
        }
    }
}
