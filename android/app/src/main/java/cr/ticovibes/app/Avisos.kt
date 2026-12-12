package cr.ticovibes.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import cr.ticovibes.app.data.Prefs
import java.util.concurrent.TimeUnit

/**
 * Avisos al celular: «ya llegó lo que pediste» y «episodio nuevo de una serie que sigues».
 *
 * El servidor guarda los avisos de cada usuario en su buzón (src/avisos.js). Android pregunta por lo
 * nuevo cada ~15 minutos con WorkManager (y al abrir la app) y lo muestra como notificación: no hace
 * falta cuenta de Google ni Firebase, y funciona en casa, por Tailscale o por internet (Cloudflare).
 * Igual que en el iPhone (Avisos.swift): mismas opciones en el perfil y mismos textos.
 */
object Avisos {
    private const val CHANNEL = "avisos"
    private const val WORK = "avisos"

    /** Revisar cada 15 minutos (lo mínimo que deja Android) mientras haya internet. Solo celulares y tabletas. */
    fun schedule(ctx: Context) {
        val req = PeriodicWorkRequestBuilder<AvisosWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, req)
    }

    fun cancel(ctx: Context) { WorkManager.getInstance(ctx).cancelUniqueWork(WORK) }

    /** ¿Android deja mostrar avisos? (desde Android 13 hay que pedir permiso). */
    fun allowed(ctx: Context): Boolean =
        (Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            NotificationManagerCompat.from(ctx).areNotificationsEnabled()

    /** Trae lo nuevo del buzón y lo muestra. La primera vez solo anota la hora (no muestra lo viejo). */
    suspend fun check(ctx: Context) {
        val prefs = Prefs(ctx)
        if (!prefs.isLoggedIn || prefs.userId.isBlank()) return
        runCatching { prefs.pickRoute() }
        val sp = ctx.getSharedPreferences("avisos", Context.MODE_PRIVATE)
        val key = "since_" + prefs.userId
        val since = sp.getLong(key, 0L)
        val box = runCatching { prefs.api().avisos(since) }.getOrNull() ?: return
        val newest = maxOf(box.now, box.avisos.maxOfOrNull { it.at } ?: 0L)
        sp.edit().putLong(key, newest).apply()
        if (since == 0L) return
        box.avisos.sortedBy { it.at }.takeLast(5).forEach { show(ctx, it) }
    }

    private fun show(ctx: Context, a: cr.ticovibes.app.data.Api.Aviso) {
        if (!allowed(ctx)) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(
            NotificationChannel(CHANNEL, "Avisos (pedidos y episodios nuevos)", NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(ctx, 0,
            Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_aviso)
            .setContentTitle(a.title)
            .setContentText(a.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(a.body))
            .setGroup(a.kind)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        runCatching { NotificationManagerCompat.from(ctx).notify(a.id.hashCode(), n) }
    }
}

class AvisosWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        Avisos.check(applicationContext)
        return Result.success()
    }
}
