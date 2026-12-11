package cr.ticovibes.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** Canciones que el usuario agregó a "Mi biblioteca". La comparten la app y la pantalla "Reproduciendo". */
object MyMusic {
    var songs by mutableStateOf<Set<String>>(emptySet())
    /** Ya se trajo del servidor para este usuario. */
    var loaded = false
}
