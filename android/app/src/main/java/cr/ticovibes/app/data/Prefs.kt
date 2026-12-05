package cr.ticovibes.app.data

import android.content.Context

/** Ajustes y progreso de reproducción guardados en el dispositivo. */
class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("ticovibes", Context.MODE_PRIVATE)

    var server: String
        get() = sp.getString("server", "") ?: ""
        set(v) = sp.edit().putString("server", v).apply()

    var password: String
        get() = sp.getString("password", "") ?: ""
        set(v) = sp.edit().putString("password", v).apply()

    val isConfigured get() = server.isNotBlank()

    /** Nombre de este aparato para Siri y Alexa ("Sala", "Cuarto"…). Vacío = apagado. */
    var deviceName: String
        get() = sp.getString("deviceName", "") ?: ""
        set(v) = sp.edit().putString("deviceName", v).apply()

    fun api() = Api(server, password)

    fun position(id: String): Long = sp.getLong("pos_$id", 0L)
    fun duration(id: String): Long = sp.getLong("dur_$id", 0L)

    /** Fracción vista (0..1) para dibujar la barrita de progreso. */
    fun progress(id: String): Float {
        val d = duration(id)
        return if (d > 0) (position(id).toFloat() / d).coerceIn(0f, 1f) else 0f
    }

    fun savePosition(id: String, positionMs: Long, durationMs: Long) {
        val e = sp.edit()
        if (durationMs > 0 && positionMs > durationMs * 0.95) {
            // Terminado: se quita de "Continuar viendo".
            e.remove("pos_$id").remove("dur_$id").remove("seen_$id").putBoolean("done_$id", true)
                .putLong("doneAt_$id", System.currentTimeMillis())
        } else if (positionMs > 15_000) {
            e.putLong("pos_$id", positionMs).putLong("seen_$id", System.currentTimeMillis())
            if (durationMs > 0) e.putLong("dur_$id", durationMs)
        }
        e.apply()
    }

    /** Mezcla el progreso del servidor (otros dispositivos) con el local; gana el más reciente. */
    fun applyServer(server: Map<String, ServerProgress>) {
        val e = sp.edit()
        for ((id, p) in server) {
            val localWhen = maxOf(sp.getLong("seen_$id", 0L), sp.getLong("doneAt_$id", 0L))
            if (p.updatedAt <= localWhen) continue
            if (p.finished) {
                e.remove("pos_$id").remove("dur_$id").remove("seen_$id").putBoolean("done_$id", true).putLong("doneAt_$id", p.updatedAt)
            } else if (p.t > 0) {
                e.putLong("pos_$id", p.t * 1000).putLong("seen_$id", p.updatedAt)
                if (p.duration > 0) e.putLong("dur_$id", p.duration * 1000)
            }
        }
        e.apply()
    }

    fun isWatched(id: String) = sp.getBoolean("done_$id", false)

    /** Ids con progreso a medias, del más reciente al más viejo. */
    fun continueWatching(): List<String> =
        sp.all.keys.filter { it.startsWith("seen_") }
            .map { it.removePrefix("seen_") }
            .sortedByDescending { sp.getLong("seen_$it", 0L) }
}
