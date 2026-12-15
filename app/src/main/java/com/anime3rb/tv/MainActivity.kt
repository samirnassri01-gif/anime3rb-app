package com.anime3rb.tv

import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import java.io.IOException
import java.util.Locale

/**
 * Anime3rb for Android.
 *
 * One fullscreen WebView runs the app's own page from the APK's assets
 * (index.html, css/, js/): the same parsers, screens and focus handling as the
 * Tizen build. Playback leaves the WebView through the AndroidPlayer bridge and
 * runs in a Media3 ExoPlayer PlayerView on top of it; if ExoPlayer cannot play
 * the URL the page falls back to its own <video>, then to the site's player.
 *
 * D-pad and media keys are turned into the page's own key codes, so a remote on
 * an Android TV box and a game pad drive the same navigation. A phone has no
 * D-pad, so js/touch.js turns a finger into the same activation the Enter key
 * does, and this shell turns a tap on the video into pause and play.
 */
class MainActivity : Activity() {

    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var playerView: PlayerView
    private lateinit var debugLine: TextView
    private var exo: ExoPlayer? = null

    companion object {
        private const val START_URL = "file:///android_asset/index.html"
        private const val BRIDGE = "AndroidPlayer"

        /* The site serves a challenge to obvious app traffic; it answers this
         * desktop Chrome user agent the way it answers a browser. */
        private const val UA_DESKTOP =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        buildUi()
        ensurePlayer()
        immersive()
        web.loadUrl(START_URL)
    }

    @Suppress("SetJavaScriptEnabled", "DEPRECATION")
    private fun buildUi() {
        root = FrameLayout(this)

        web = WebView(this)
        web.setBackgroundColor(Color.BLACK)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            // The page is loaded from a file origin and reads anime3rb.com and
            // video.vid3rb.com with XHR, and the site sends no CORS headers.
            allowFileAccessFromFileURLs = true
            allowUniversalAccessFromFileURLs = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = UA_DESKTOP
        }
        web.webViewClient = WebViewClient()
        web.webChromeClient = WebChromeClient()
        web.addJavascriptInterface(Bridge(), BRIDGE)
        root.addView(
            web,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )

        playerView = PlayerView(this)
        playerView.useController = false
        playerView.resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
        playerView.setShutterBackgroundColor(Color.BLACK)
        playerView.keepScreenOn = true
        playerView.visibility = View.GONE
        // A phone has no OK key on the video: a tap there pauses it or plays it
        // on, and the page's debug line says which.
        playerView.setOnClickListener {
            exo?.let { p ->
                val note: String
                when {
                    p.isPlaying -> {
                        p.pause()
                        note = "paused"
                    }
                    p.playbackState == Player.STATE_ENDED -> {
                        p.seekTo(0L)
                        p.play()
                        note = "playing"
                    }
                    else -> {
                        p.play()
                        note = "playing"
                    }
                }
                jsExoNote("tap $note")
            }
        }
        root.addView(
            playerView,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )

        debugLine = TextView(this)
        debugLine.setTextColor(Color.rgb(0x79, 0xff, 0xb0))
        debugLine.setBackgroundColor(Color.argb(200, 0, 0, 0))
        debugLine.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
        debugLine.typeface = Typeface.MONOSPACE
        debugLine.setPadding(dp(6), dp(2), dp(6), dp(2))
        debugLine.maxLines = 3
        debugLine.ellipsize = TextUtils.TruncateAt.END
        debugLine.textDirection = View.TEXT_DIRECTION_LTR
        debugLine.textAlignment = View.TEXT_ALIGNMENT_VIEW_START
        debugLine.visibility = View.GONE
        root.addView(
            debugLine,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM
            )
        )

        setContentView(root)
    }

    /* ---------- the bridge the page calls ---------- */

    private inner class Bridge {

        /** Returns "ok" when the shell takes the URL, "reject" when it will not. */
        @JavascriptInterface
        fun play(url: String?): String {
            if (url.isNullOrBlank() || !url.startsWith("http")) return "reject"
            runOnUiThread { startExo(url) }
            return "ok"
        }

        @JavascriptInterface
        fun stop() {
            runOnUiThread { stopExo() }
        }

        @JavascriptInterface
        fun toggle() {
            runOnUiThread {
                val p = exo ?: return@runOnUiThread
                if (p.isPlaying) p.pause() else p.play()
            }
        }

        @JavascriptInterface
        fun seekBy(seconds: Int) {
            runOnUiThread {
                val p = exo ?: return@runOnUiThread
                p.seekTo((p.currentPosition + seconds * 1000L).coerceAtLeast(0L))
            }
        }

        /** The page's own debug line, shown over the video as well. */
        @JavascriptInterface
        fun debug(text: String?) {
            runOnUiThread {
                val line = text ?: ""
                debugLine.text = line
                debugLine.visibility = if (line.isEmpty()) View.GONE else View.VISIBLE
            }
        }

        @JavascriptInterface
        fun exitApp() {
            runOnUiThread { finish() }
        }
    }

    /* ---------- the media request ---------- */

    /**
     * The site hands a media URL to a request that looks like the page which
     * asked for it. A /download/ URL fetched without the Referer answers with
     * HTML, and ExoPlayer sits in "buffering" on that body forever without an
     * error, which is exactly the black picture he photographed.
     *
     * So every media request carries the same desktop browser identity as the
     * WebView, keeps it across redirects, and a body that is not video fails
     * the tier at once so the page can move on.
     */
    private class SiteDataSource(context: Context) : BaseDataSource(true) {

        private val inner: DataSource = DefaultHttpDataSource.Factory()
            .setUserAgent(UA_DESKTOP)
            .setDefaultRequestProperties(
                mapOf(
                    "Referer" to "https://anime3rb.com/",
                    "Accept" to "video/mp4,video/*;q=0.9,*/*;q=0.5",
                    "Accept-Language" to "ar,en;q=0.8"
                )
            )
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(15_000)
            .setReadTimeoutMs(15_000)
            .createDataSource()

        override fun open(dataSpec: DataSpec): Long {
            transferInitializing(dataSpec)
            val length = inner.open(dataSpec)
            val type = contentType()
            if (type.contains("text/") || type.contains("html") || type.contains("json") || type.contains("xml")) {
                try {
                    inner.close()
                } catch (ignored: Exception) {
                    // nothing to release
                }
                throw IOException("content-type " + type + " (not video)")
            }
            transferStarted(dataSpec)
            return length
        }

        private fun contentType(): String {
            for ((name, values) in inner.responseHeaders) {
                if (name.equals("Content-Type", true)) {
                    return (values.firstOrNull() ?: "").lowercase(Locale.ROOT)
                }
            }
            return ""
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            val read = inner.read(buffer, offset, length)
            if (read == C.RESULT_END_OF_INPUT) transferEnded() else bytesTransferred(read)
            return read
        }

        override fun getUri(): Uri? = inner.uri

        override fun getResponseHeaders(): Map<String, List<String>> = inner.responseHeaders

        override fun close() {
            try {
                inner.close()
            } finally {
                transferEnded()
            }
        }

        class Factory(private val context: Context) : DataSource.Factory {
            override fun createDataSource(): DataSource = SiteDataSource(context)
        }
    }

    /* ---------- ExoPlayer ---------- */

    private fun ensurePlayer(): ExoPlayer {
        exo?.let { return it }

        val player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(SiteDataSource.Factory(this)))
            .build()
        player.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) {
                when (state) {
                    Player.STATE_BUFFERING -> jsExoNote("buffering")
                    Player.STATE_READY -> jsExoNote(if (player.playWhenReady) "playing" else "ready")
                    Player.STATE_ENDED -> jsExoNote("ended")
                    else -> Unit
                }
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) jsExoNote("playing")
            }

            override fun onPlayerError(error: PlaybackException) {
                hideVideo()
                val code = error.errorCodeName.replace("ERROR_CODE_", "")
                val cause = error.cause?.message
                jsExoError(if (cause.isNullOrBlank()) code else code + ": " + cause)
            }
        })
        playerView.player = player
        exo = player
        return player
    }

    private fun startExo(url: String) {
        val player = ensurePlayer()
        try {
            playerView.visibility = View.VISIBLE
            debugLine.visibility = View.VISIBLE
            player.setMediaItem(MediaItem.fromUri(url))
            player.prepare()
            player.playWhenReady = true
        } catch (e: Exception) {
            hideVideo()
            jsExoError("open")
        }
    }

    private fun stopExo() {
        exo?.let { player ->
            try {
                player.stop()
            } catch (e: Exception) {
                // already stopped
            }
            try {
                player.clearMediaItems()
            } catch (e: Exception) {
                // nothing loaded
            }
        }
        hideVideo()
    }

    private fun hideVideo() {
        playerView.visibility = View.GONE
    }

    /* ---------- talking to the page ---------- */

    private fun js(code: String) {
        runOnUiThread {
            try {
                web.evaluateJavascript(code, null)
            } catch (e: Exception) {
                // the page is not there yet
            }
        }
    }

    private fun jsExoNote(state: String) = js("window.Player && window.Player.exoNote(${jsString(state)})")

    private fun jsExoError(code: String) = js("window.Player && window.Player.exoError(${jsString(code)})")

    private fun jsString(value: String): String {
        val out = StringBuilder("\"")
        for (ch in value) {
            when (ch) {
                '"' -> out.append("\\\"")
                '\\' -> out.append("\\\\")
                '\n' -> out.append("\\n")
                '\r' -> out.append("\\r")
                '\t' -> out.append("\\t")
                else -> if (ch.code < 0x20) out.append(' ') else out.append(ch)
            }
        }
        return out.append('"').toString()
    }

    /* ---------- keys ---------- */

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) goBack()
            return true
        }

        val code = jsKeyCode(event.keyCode)
        if (code < 0) return super.dispatchKeyEvent(event)

        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount < 4) {
            js("window.__a3key && window.__a3key($code)")
        }
        return true
    }

    private fun jsKeyCode(keyCode: Int): Int = when (keyCode) {
        KeyEvent.KEYCODE_DPAD_LEFT -> 37
        KeyEvent.KEYCODE_DPAD_RIGHT -> 39
        KeyEvent.KEYCODE_DPAD_UP -> 38
        KeyEvent.KEYCODE_DPAD_DOWN -> 40
        KeyEvent.KEYCODE_DPAD_CENTER,
        KeyEvent.KEYCODE_ENTER,
        KeyEvent.KEYCODE_NUMPAD_ENTER -> 13
        KeyEvent.KEYCODE_MEDIA_PLAY,
        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> 415
        KeyEvent.KEYCODE_MEDIA_PAUSE -> 19
        KeyEvent.KEYCODE_MEDIA_STOP -> 413
        KeyEvent.KEYCODE_MEDIA_REWIND -> 412
        KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> 417
        else -> -1
    }

    /**
     * The page walks one screen up per back; from home it asks the shell to
     * close the app. 'exit' comes back when there was nowhere left to go.
     */
    private fun goBack() {
        try {
            web.evaluateJavascript("(window.__a3back ? window.__a3back() : 'exit')") { result ->
                if (result == null || result == "null" || result.contains("exit")) finish()
            }
        } catch (e: Exception) {
            finish()
        }
    }

    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        goBack()
    }

    /* ---------- window ---------- */

    @Suppress("DEPRECATION")
    private fun immersive() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.let { controller ->
                controller.hide(WindowInsets.Type.systemBars())
                controller.systemBarsBehavior =
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) immersive()
    }

    override fun onDestroy() {
        try {
            exo?.release()
        } catch (e: Exception) {
            // already gone
        }
        exo = null
        try {
            web.destroy()
        } catch (e: Exception) {
            // already gone
        }
        super.onDestroy()
    }

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density + 0.5f).toInt()
}
