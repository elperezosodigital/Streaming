package cr.ticovibes.app.ui

import android.view.HapticFeedbackConstants
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

// Índice A–Z al costado derecho de Artistas, Álbumes y Canciones, como en Apple Music y en el iPhone
// (pedido de Hernan, 2026-12-18): se toca una letra o se arrastra el dedo por la columna y la lista salta.

object IndexLetters {
    val all: List<String> = ('A'..'Z').map { it.toString() } + "#"

    /** La letra de un nombre: sin tildes y en mayúscula; números y símbolos van a «#». */
    fun letter(name: String): String {
        val c = plainText(name.trim()).firstOrNull()?.uppercaseChar() ?: return "#"
        return if (c in 'A'..'Z') c.toString() else "#"
    }

    /** Letra -> posición del primer elemento con esa letra (en el orden de la lista). */
    fun <T> targets(list: List<T>, name: (T) -> String): Map<String, Int> {
        val out = HashMap<String, Int>()
        list.forEachIndexed { i, x -> out.putIfAbsent(letter(name(x)), i) }
        return out
    }
}

private val ROW = 15.dp

/**
 * La columna de letras. [targets] dice a qué posición salta cada letra; si una letra no tiene nada,
 * salta a la siguiente que sí tenga (o a la anterior, al final). En la tele no sale (se usa el control).
 */
@Composable
fun BoxScope.AlphabetIndex(targets: Map<String, Int>, count: Int, onJump: suspend (Int) -> Unit) {
    if (Device.isTv || count < 20) return
    val view = LocalView.current
    val rowPx = with(LocalDensity.current) { ROW.toPx() }
    val scope = rememberCoroutineScope()
    var current by remember { mutableStateOf<String?>(null) }
    fun pick(y: Float) {
        val letters = IndexLetters.all
        val i = (y / rowPx).toInt().coerceIn(0, letters.size - 1)
        if (letters[i] == current) return
        current = letters[i]
        val pos = (i until letters.size).firstNotNullOfOrNull { targets[letters[it]] }
            ?: (i - 1 downTo 0).firstNotNullOfOrNull { targets[letters[it]] } ?: return
        view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
        scope.launch { onJump(pos) }
    }
    Column(
        Modifier.align(Alignment.CenterEnd).padding(end = 2.dp).width(22.dp)
            .pointerInput(targets) { detectTapGestures { pick(it.y); current = null } }
            .pointerInput(targets) {
                detectVerticalDragGestures(onDragStart = { pick(it.y) }, onDragEnd = { current = null }, onDragCancel = { current = null }) { change, _ ->
                    change.consume(); pick(change.position.y)
                }
            },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        IndexLetters.all.forEach { l ->
            Box(Modifier.size(22.dp, ROW), Alignment.Center) {
                Text(l, fontSize = 11.sp, fontWeight = FontWeight.SemiBold,
                    color = if (targets.containsKey(l)) CR.Rojo else CR.Texto2.copy(alpha = 0.5f))
            }
        }
    }
}
