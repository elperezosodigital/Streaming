package cr.ticovibes.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri

/**
 * Imagen de TicoVibes en «Tus apps y canales» del Fire TV. La tienda de Amazon guarda una copia del ícono
 * al instalar la app y no la cambia al actualizar: «Clear cache» solo vuelve a leer esa copia vieja.
 * Aquí se le avisa, una vez por versión, que TicoVibes «salió» y «entró», para que guarde el ícono nuevo.
 * El aviso va solo a la tienda: no se desinstala ni se borra nada. Después hay que hacer Force stop y
 * Clear cache del Appstore para verlo.
 *
 * Es un aviso sin documentar de Amazon. Otro desarrollador lo midió en Fire OS 7:
 * https://github.com/victortrinh/better-iptv/pull/331. Si la tienda ya no lo atiende, no pasa nada.
 */
object IconoFireTv {
    private const val TIENDA = "com.amazon.venezia"
    private const val RECEPTOR = "com.amazon.mas.client.apps.AppManagerBroadcastReceiver"

    fun renovar(ctx: Context) {
        if (!ctx.packageManager.hasSystemFeature("amazon.hardware.fire_tv")) return
        val prefs = ctx.getSharedPreferences("icono_firetv", Context.MODE_PRIVATE)
        if (prefs.getInt("version", 0) == BuildConfig.VERSION_CODE) return
        runCatching {
            val tienda = ctx.packageManager.getPackageInfo(TIENDA, 0).versionName
            val app = Uri.fromParts("package", ctx.packageName, null)
            for (accion in listOf("PACKAGE_REMOVED", "PACKAGE_ADDED"))
                ctx.sendBroadcast(Intent("com.amazon.tv.action.$accion", app).setClassName(TIENDA, RECEPTOR))
            prefs.edit().putInt("version", BuildConfig.VERSION_CODE).apply()
            Diag.log("ícono", "aviso a la tienda $tienda · ${Diag.device()}")
        }.onFailure { Diag.log("ícono", "no se pudo avisar a la tienda: $it") }
    }
}

/** Recién actualizada la app. Si el aviso de Android no llega, MainActivity lo hace al abrirla. */
class ActualizadaReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) IconoFireTv.renovar(context)
    }
}
