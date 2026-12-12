package cr.ticovibes.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * Actualizaciones sin tienda: la app pregunta al servidor si hay versión nueva
 * (GET /api/app/android), baja el APK (/app/android.apk) y abre el instalador de Android.
 */
object Updater {
    data class Update(val versionCode: Int, val versionName: String, val size: Long, val url: String)

    val currentCode get() = BuildConfig.VERSION_CODE
    val currentName: String get() = BuildConfig.VERSION_NAME

    /** La versión nueva, o null si ya está al día (o el servidor no tiene APK publicado). */
    suspend fun check(api: Api): Update? = withContext(Dispatchers.IO) {
        runCatching {
            val conn = URL("${api.baseUrl}/api/app/android").openConnection() as HttpURLConnection
            try {
                conn.connectTimeout = 6000; conn.readTimeout = 10000
                if (conn.responseCode != 200) return@runCatching null
                val o = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                val u = Update(o.getInt("versionCode"), o.optString("versionName"), o.optLong("size"), o.optString("url", "/app/android.apk"))
                u.takeIf { it.versionCode > currentCode }
            } finally { conn.disconnect() }
        }.getOrNull()
    }

    /** Baja el APK a la caché de la app (si ya está bajado completo, lo reutiliza). */
    suspend fun download(context: Context, api: Api, u: Update, onProgress: (Float) -> Unit): File = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "actualizacion").apply { mkdirs() }
        val out = File(dir, "TicoVibes-${u.versionCode}.apk")
        if (u.size > 0 && out.length() == u.size) return@withContext out
        dir.listFiles()?.forEach { it.delete() }
        val part = File(dir, "TicoVibes-${u.versionCode}.part")
        val url = if (u.url.startsWith("http")) u.url else api.baseUrl + u.url
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 10000; conn.readTimeout = 60000
            if (conn.responseCode != 200) throw Exception("El servidor respondió ${conn.responseCode}")
            val total = conn.getHeaderField("Content-Length")?.toLongOrNull()?.takeIf { it > 0 } ?: u.size // contentLengthLong no existe en Fire OS 5
            part.outputStream().use { o ->
                conn.inputStream.use { i ->
                    val buf = ByteArray(64 * 1024); var done = 0L; var last = 0L
                    while (true) {
                        val n = i.read(buf); if (n < 0) break
                        o.write(buf, 0, n); done += n
                        val now = System.currentTimeMillis()
                        if (total > 0 && now - last > 300) { last = now; withContext(Dispatchers.Main) { onProgress(done.toFloat() / total) } }
                    }
                }
            }
            // Un APK cortado da «Error al analizar el paquete»: revisar que llegó completo antes de ofrecerlo.
            if (total > 0 && part.length() != total) { part.delete(); throw Exception("la descarga se cortó, intenta de nuevo") }
            if (!part.renameTo(out)) throw Exception("no se pudo guardar el archivo")
        } finally { conn.disconnect() }
        out
    }

    // Android 11+ CIERRA la app cuando uno activa «Permitir de esta fuente»: lo que estaba en memoria se pierde.
    // Por eso el APK pendiente se anota en disco y la app lo instala sola al volver a abrirse.
    private fun sp(context: Context) = context.getSharedPreferences("actualizacion", Context.MODE_PRIVATE)

    fun setPending(context: Context, apk: File?) {
        sp(context).edit().apply { if (apk == null) remove("apk") else putString("apk", apk.absolutePath) }.apply()
    }

    /** El APK que quedó esperando el permiso, si todavía es más nuevo que esta versión. */
    fun pending(context: Context): File? {
        val f = sp(context).getString("apk", null)?.let(::File) ?: return null
        val code = Regex("TicoVibes-(\\d+)\\.apk").find(f.name)?.groupValues?.get(1)?.toIntOrNull() ?: 0
        if (f.exists() && code > currentCode) return f
        setPending(context, null)
        if (code <= currentCode) File(context.cacheDir, "actualizacion").listFiles()?.forEach { it.delete() } // ya se instaló
        return null
    }

    /** Lo que devuelve el instalador de Android, en palabras (null = salió bien o la persona canceló). */
    fun explain(resultCode: Int, data: Intent?): String? {
        if (resultCode == android.app.Activity.RESULT_OK || resultCode == android.app.Activity.RESULT_CANCELED) return null
        val code = data?.getIntExtra("android.intent.extra.INSTALL_RESULT", 0) ?: 0
        return when (code) {
            -7, -104 -> "Android no la deja instalar encima porque la app que tienes está firmada distinto. Desinstala TicoVibes una vez e instálala de nuevo (en el Fire TV con Downloader: la dirección del servidor + /tv)."
            -25 -> "La versión bajada es más vieja que la instalada."
            -4 -> "No hay espacio suficiente para instalar la actualización."
            in -110..-100 -> "El archivo de la actualización llegó dañado. Vuelve a intentarlo."
            else -> "Android no pudo instalar la actualización (código $code). Vuelve a intentarlo."
        }
    }

    /** true si Android ya deja a TicoVibes instalar apps; si no, abre ese permiso en Ajustes. */
    fun ensurePermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < 26 || context.packageManager.canRequestPackageInstalls()) return true
        context.startActivity(
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
        return false
    }

    fun ensurePermissionQuiet(context: Context): Boolean =
        Build.VERSION.SDK_INT < 26 || context.packageManager.canRequestPackageInstalls()

    /** El pedido para el instalador de Android con el APK descargado ("Instalar"); devuelve el resultado. */
    fun installIntent(context: Context, apk: File): Intent {
        val uri = if (Build.VERSION.SDK_INT >= 24) FileProvider.getUriForFile(context, "${context.packageName}.archivos", apk) else Uri.fromFile(apk)
        @Suppress("DEPRECATION")
        return Intent(Intent.ACTION_INSTALL_PACKAGE)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_RETURN_RESULT, true)
    }
}
