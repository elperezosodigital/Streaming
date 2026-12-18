package cr.ticovibes.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.Toast
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView

/**
 * TV en vivo: la señal oficial de un canal (el .m3u8 que publica en su propia página) a pantalla
 * completa. La señal va directo del canal al aparato; no pasa por el servidor. Atrás la cierra.
 */
class LiveTvActivity : Activity() {
    private var player: ExoPlayer? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        val url = intent.getStringExtra(EXTRA_URL)
        val name = intent.getStringExtra(EXTRA_NAME) ?: "El canal"
        // Señales de canales: solo https. Escenas del propio server (EXTRA_OWN): también http de la casa.
        val own = intent.getBooleanExtra(EXTRA_OWN, false)
        if (url == null || !(url.startsWith("https://") || (own && url.startsWith("http://")))) { finish(); return }
        val p = ExoPlayer.Builder(this).build()
        player = p
        val view = PlayerView(this).apply {
            setBackgroundColor(Color.BLACK)
            this.player = p
            useController = true
            controllerShowTimeoutMs = 2500
            keepScreenOn = true
            isFocusable = true
            requestFocus()
        }
        setContentView(FrameLayout(this).apply { setBackgroundColor(Color.BLACK); addView(view, FrameLayout.LayoutParams(-1, -1)) })
        p.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                Toast.makeText(this@LiveTvActivity, "$name no responde en este momento.", Toast.LENGTH_LONG).show()
                finish()
            }
        })
        p.setMediaItem(MediaItem.Builder().setUri(url).apply { if (!own) setMimeType(MimeTypes.APPLICATION_M3U8) }.build())
        p.playWhenReady = true
        p.prepare()
    }

    override fun onStop() { super.onStop(); player?.pause() }
    override fun onStart() { super.onStart(); player?.play() }
    override fun onDestroy() {
        player?.release()
        player = null
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_URL = "url"
        private const val EXTRA_NAME = "name"
        private const val EXTRA_OWN = "own"
        fun intent(ctx: Context, url: String, name: String): Intent =
            Intent(ctx, LiveTvActivity::class.java).putExtra(EXTRA_URL, url).putExtra(EXTRA_NAME, name)
        /** Un video corto del propio server (una escena compartida): mp4, puede ser http dentro de la casa. */
        fun clipIntent(ctx: Context, url: String, name: String): Intent = intent(ctx, url, name).putExtra(EXTRA_OWN, true)
    }
}
