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

    /** Baja el APK a la caché de la app. */
    suspend fun download(context: Context, api: Api, u: Update, onProgress: (Float) -> Unit): File = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "actualizacion").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val out = File(dir, "TicoVibes-${u.versionCode}.apk")
        val url = if (u.url.startsWith("http")) u.url else api.baseUrl + u.url
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 10000; conn.readTimeout = 60000
            if (conn.responseCode != 200) throw Exception("El servidor respondió ${conn.responseCode}")
            val total = conn.contentLengthLong.takeIf { it > 0 } ?: u.size
            out.outputStream().use { o ->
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
        } finally { conn.disconnect() }
        out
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

    /** Abre el instalador de Android con el APK descargado ("Instalar"). */
    fun install(context: Context, apk: File) {
        val uri = if (Build.VERSION.SDK_INT >= 24) FileProvider.getUriForFile(context, "${context.packageName}.archivos", apk) else Uri.fromFile(apk)
        @Suppress("DEPRECATION")
        val intent = Intent(Intent.ACTION_INSTALL_PACKAGE)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }
}
