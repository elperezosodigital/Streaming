package cr.ticovibes.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout

/**
 * Video en vivo de una emisora (Teletica Radio, Columbia, Fides…) a pantalla completa.
 * Se muestra con el reproductor de YouTube incrustado (iframe), que es la forma permitida de
 * ver un video de YouTube dentro de otra app. Atrás lo cierra y vuelve a la lista de emisoras.
 */
class RadioVideoActivity : Activity() {
    private var web: WebView? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        val embed = intent.getStringExtra(EXTRA_EMBED)
        if (embed == null || !embed.startsWith("https://www.youtube.com/embed/")) { finish(); return }
        val w = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false // que arranque solo (no hay "toque" en la tele)
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                // Los enlaces dentro del reproductor (logo de YouTube, "ver en YouTube") no se abren aquí.
                @Deprecated("Deprecated in Java")
                override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean = true
            }
            isFocusable = true
            isFocusableInTouchMode = true
        }
        web = w
        setContentView(FrameLayout(this).apply { setBackgroundColor(Color.BLACK); addView(w, FrameLayout.LayoutParams(-1, -1)) })
        // El reproductor de YouTube exige saber desde qué página se incrusta: por eso va dentro de
        // una página pequeña con dirección https (si no, muestra "Error 153").
        val html = """<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{border:0;width:100%;height:100%}</style>
            </head><body><iframe src="${embed.replace("\"", "")}" allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowfullscreen></iframe></body></html>"""
        w.loadDataWithBaseURL("https://ticovibes.app/", html, "text/html", "utf-8", null)
        w.requestFocus()
    }

    override fun onPause() { super.onPause(); web?.onPause() }
    override fun onResume() { super.onResume(); web?.onResume() }
    override fun onDestroy() {
        web?.apply { loadUrl("about:blank"); destroy() }
        web = null
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_EMBED = "embed"
        fun intent(ctx: Context, embed: String): Intent =
            Intent(ctx, RadioVideoActivity::class.java).putExtra(EXTRA_EMBED, embed)
    }
}
