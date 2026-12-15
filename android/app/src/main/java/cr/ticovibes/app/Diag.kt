package cr.ticovibes.app

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Registro de fallas de la app: guarda las últimas líneas (por qué el tráiler no se ve, errores de video,
 * cierres) en registro.txt. Se ve en Perfil → «Registro de fallas» y se puede mandar al servidor,
 * donde el administrador lo lee en ⚙ → «Registro de fallas de las apps».
 */
object Diag {
    private const val MAX = 400
    private val lines = ArrayDeque<String>()
    private val fmt = SimpleDateFormat("MM-dd HH:mm:ss", Locale.US)
    private var loaded = false

    private fun file() = TicoApp.context?.let { java.io.File(it.filesDir, "registro.txt") }

    @Synchronized
    private fun load() {
        if (loaded) return
        loaded = true
        runCatching { file()?.takeIf { it.exists() }?.readLines()?.takeLast(MAX)?.forEach { lines.addLast(it) } }
    }

    @Synchronized
    fun log(tag: String, msg: String) {
        load()
        val line = "${fmt.format(Date())} [$tag] ${msg.replace('\n', ' ').take(500)}"
        if (lines.lastOrNull()?.substringAfter(' ')?.substringAfter(' ') == line.substringAfter(' ').substringAfter(' ')) return // sin repetir
        lines.addLast(line)
        while (lines.size > MAX) lines.removeFirst()
        android.util.Log.i("TicoVibes", line)
        runCatching { file()?.writeText(lines.joinToString("\n")) }
    }

    @Synchronized
    fun text(): String { load(); return lines.joinToString("\n") }

    @Synchronized
    fun clear() { lines.clear(); runCatching { file()?.delete() } }

    fun device(): String = "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL} · Android ${android.os.Build.VERSION.RELEASE}"

    fun webViewVersion(): String = runCatching {
        if (android.os.Build.VERSION.SDK_INT >= 26) android.webkit.WebView.getCurrentWebViewPackage()?.let { "${it.packageName} ${it.versionName}" } ?: "?"
        else "?"
    }.getOrDefault("?")
}
