package com.anime3rb.tv

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager as WebCookieManager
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
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.CookieHandler
import java.net.CookieManager
import java.net.CookiePolicy
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/**
 * Anime3rb for Android.
 *
 * One fullscreen WebView runs the app's own page from the APK's assets
 * (index.html, css/, js/): the same parsers, screens and focus handling as the
 * Tizen build. Playback leaves the WebView through the AndroidPlayer bridge and
 * runs in a Media3 ExoPlayer PlayerView on top of it; if ExoPlayer cannot play
 * the URL the page falls back to its own <video>, then to the site's player.
 *
 * A second, hidden WebView (`origin`) sits loaded at https://anime3rb.com/ and
 * is the app's fetch tunnel: the page asks it for every site page through the
 * AndroidPlayer bridge, the fetch runs from inside the site's own page, and
 * the answer comes back through the A3Origin bridge (see js/origin.js). That
 * is what passes Cloudflare's challenge, which no header on an app request
 * does - on 15 Dec 2026 the phone's IP was refused on every route, search
 * first and then the home page. The old native fetch stays as the fallback.
 *
 * Search needed one more step and has it now (originNav): the bridge WebView
 * itself NAVIGATES to the search URL - a real document navigation, the same
 * thing a typed address or a submitted form does - and the finished page's
 * outerHTML is read back. A fetch from inside the page was still refused on
 * his phone while the home page came through the same bridge (his
 * diagnostics: home 200, search blocked). A Cloudflare interstitial that comes
 * instead is waited out inside the page, and after the answer the bridge is
 * put back on the site's home so every later fetch keeps its warm page.
 *
 * D-pad and media keys are turned into the page's own key codes, so a remote on
 * an Android TV box and a game pad drive the same navigation. A phone has no
 * D-pad, so js/touch.js turns a finger into the same activation the Enter key
 * does, and this shell turns a tap on the video into pause and play.
 */
class MainActivity : Activity() {

    private lateinit var root: FrameLayout
    private lateinit var web: WebView

    /* The hidden WebView at the site's own address. Every page fetch travels
     * through it, because only a browser engine running the site's own
     * JavaScript passes the challenge the site serves to app traffic. */
    private lateinit var origin: WebView
    @Volatile private var originReady = false
    @Volatile private var originFailed = false
    @Volatile private var originLoaded = false
    private var originProbeTries = 0
    private var originReloads = 0
    private val originTimeout = Runnable { originGiveUp() }

    /* One navigation of the bridge, in flight: the request id the page is
     * waiting on, the pages it went through, and whether it has answered. */
    @Volatile private var navPending: String? = null
    @Volatile private var navAnswered = false
    private var navPages = 0
    private val navStages = mutableListOf<String>()
    private val originNavTimeout = Runnable {
        if (navPending != null && !navAnswered) {
            navStages.add("timeout")
            finishOriginNav(0, "", navStages.toList())
        }
    }
    private lateinit var playerView: PlayerView
    private lateinit var debugLine: TextView
    private var exo: ExoPlayer? = null

    /* A throwaway player for the diagnostics screen's 8 s attempt, so the
     * screen he is watching is never taken over by the test. */
    private var diagPlayer: ExoPlayer? = null

    /* The phone as the TV's proxy (see PageProxy): the TV's engine cannot pass
     * the site's challenge, this phone's bridge can. One callback per request
     * in flight, keyed by the id the proxy made up. */
    private var proxyHost: PageProxy.Host? = null
    private val proxyPending = ConcurrentHashMap<String, (Int, String) -> Unit>()
    private val proxyWatch = ConcurrentHashMap<String, Runnable>()

    /* One cookie jar for every page this shell fetches: what the home page is
     * given goes to the search and to every episode after it, which is what a
     * browser does and what the site's own wall expects. */
    private val cookies = CookieManager(null, CookiePolicy.ACCEPT_ALL)

    companion object {
        private const val START_URL = "file:///android_asset/index.html"
        private const val BRIDGE = "AndroidPlayer"

        /* The hidden WebView and the interface it answers through. */
        private const val ORIGIN_JS = "A3Origin"
        private const val SITE_URL = "https://anime3rb.com/"
        private const val ORIGIN_MAX_RELOADS = 3
        private const val ORIGIN_PAGE_TIMEOUT_MS = 15000L
        private const val ORIGIN_PROBE_DELAY_MS = 2500L

        /* One navigation of the bridge, all in: the page gives a challenge
         * 10 s to clear, and the shell gives the navigation 13 s before it
         * answers "nothing" so the screen is never left waiting. */
        private const val ORIGIN_NAV_CHALLENGE_MS = 10000L
        private const val ORIGIN_NAV_TIMEOUT_MS = 13000L

        /* The hosts a media request needs the site's cookies for: the site
         * itself and the video host its player page lives on. */
        private val MEDIA_COOKIE_URLS = listOf(
            "https://anime3rb.com/",
            "https://video.vid3rb.com/"
        )

        /* The site serves a challenge to obvious app traffic; it answers this
         * desktop Chrome user agent the way it answers a browser. */
        private const val UA_DESKTOP =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

        /* The diagnostics screen gives ExoPlayer 8 s to reach READY. */
        private const val DIAG_EXO_MS = 8000L
        private const val DIAG_HTTP_TIMEOUT_MS = 6000

        /* One page of the site, fetched by the shell for the page. */
        private const val PAGE_TIMEOUT_MS = 15000
        private const val MAX_PAGE_CHARS = 700000

        /* The proxy the TV reads its pages through. A page it cannot answer
         * inside 18 s is a timeout, never a page that lands after the TV has
         * given up on it. */
        private const val REQ_NOTIFICATIONS = 8082
        private const val PROXY_ANSWER_TIMEOUT_MS = 18000L
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CookieHandler.setDefault(cookies)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        buildUi()
        ensurePlayer()
        immersive()
        web.loadUrl(START_URL)
        loadOrigin()
        startProxy()
        requestNotifications()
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

        /* The bridge: 1x1 px in the corner, never focused, never touched. It
         * is a real page at the site's own address, so it holds the site's
         * cookies and passes what a browser passes. It draws one pixel of
         * black under the debug line; nothing else shows. */
        origin = WebView(this)
        origin.setBackgroundColor(Color.BLACK)
        origin.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = UA_DESKTOP
            mediaPlaybackRequiresUserGesture = false
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(false)
            useWideViewPort = true
            loadWithOverviewMode = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        }
        origin.isFocusable = false
        origin.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        origin.setOnTouchListener { _, _ -> true }
        try {
            WebCookieManager.getInstance().setAcceptCookie(true)
            WebCookieManager.getInstance().setAcceptThirdPartyCookies(origin, true)
        } catch (e: Exception) {
            // an old WebView with no per-view cookie switch
        }
        origin.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                /* A navigation that is in flight owns the bridge: its page is
                 * read back, and the bridge is not probed until it is home
                 * again. */
                if (navPending != null) {
                    if (!navAnswered) {
                        navPages += 1
                        if (navPages > 1) navStages.add("interstitial")
                        readOriginNav()
                    }
                    return
                }
                originLoaded = true
                originProbeTries = 1
                if (!originReady && !originFailed) probeOrigin()
            }
        }
        origin.webChromeClient = WebChromeClient()
        origin.addJavascriptInterface(OriginBridge(), ORIGIN_JS)
        root.addView(
            origin,
            FrameLayout.LayoutParams(1, 1, Gravity.BOTTOM or Gravity.END)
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

        /* ---------- the phone ---------- */

        /** 'phone' or 'tv': the page types with a real keyboard on one and with
         *  its on-screen keypad on the other. */
        @JavascriptInterface
        fun device(): String = if (isTelevision()) "tv" else "phone"

        /** The system keyboard, up for the search field, away when it closes. */
        @JavascriptInterface
        fun showKeyboard(on: Boolean): String {
            runOnUiThread {
                try {
                    val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
                    if (on) {
                        web.requestFocus()
                        web.postDelayed({
                            try {
                                imm.showSoftInput(web, InputMethodManager.SHOW_FORCED)
                            } catch (ignored: Exception) {
                                // no keyboard service on this device
                            }
                        }, 120L)
                    } else {
                        imm.hideSoftInputFromWindow(web.windowToken, 0)
                    }
                } catch (e: Exception) {
                    // a TV box has no soft keyboard and says so by throwing
                }
            }
            return "ok"
        }

        /* ---------- the bridge, for js/origin.js ---------- */

        /** loading | ready | failed, as the hidden WebView stands right now. */
        @JavascriptInterface
        fun originState(): String {
            return when {
                originReady -> "ready"
                originFailed -> "failed"
                else -> "loading"
            }
        }

        /**
         * One page, asked for from inside the site's own page: the answer
         * arrives at window.Origin.onFetch(id, status, body). "reject" means
         * this shell will not take it (not http, not the site's host, or the
         * bridge is not up), and the page falls back to the native fetch.
         */
        @JavascriptInterface
        fun originFetch(url: String?, id: String?): String {
            val tag = id ?: return "reject"
            if (url.isNullOrBlank() || !url.startsWith("http")) return "reject"
            if (!originAllowed(url)) return "reject"
            if (!originReady || navPending != null) return "reject"
            runOnUiThread { evalOriginFetch(url, tag) }
            return "ok"
        }

        /**
         * One page as a document, inside the site's own page: the bridge
         * navigates a hidden iframe to it and hands the document back. This is
         * the shape the site's own search form produces - a browser navigating
         * to /search?q=… - which its wall answers, while a script's fetch of
         * the same URL is the shape it refuses (his diagnostics: home 200,
         * search blocked).
         */
        @JavascriptInterface
        fun originDoc(url: String?, id: String?): String {
            val tag = id ?: return "reject"
            if (url.isNullOrBlank() || !url.startsWith("http")) return "reject"
            if (!originAllowed(url)) return "reject"
            if (!originReady || navPending != null) return "reject"
            runOnUiThread { evalOriginDoc(url, tag) }
            return "ok"
        }

        /**
         * One page by NAVIGATION: the bridge WebView itself is sent to the URL
         * - exactly what a typed address or a submitted form does - and the
         * finished document comes back on window.Origin.onNav(id, status, body,
         * stages). "reject" means this shell will not take it (not the site's
         * host, not http, or the bridge is not up); the page then tries the
         * iframe route, then the native one.
         */
        @JavascriptInterface
        fun originNav(url: String?, id: String?): String {
            val tag = id ?: return "reject"
            if (url.isNullOrBlank() || !url.startsWith("http")) return "reject"
            if (!originAllowed(url)) return "reject"
            if (!originReady) return "reject"
            if (navPending != null) return "reject"
            runOnUiThread { startOriginNav(url, tag) }
            return "ok"
        }

        /** Reload the bridge once, after a fetch came back refused. */
        @JavascriptInterface
        fun originReload(): String {
            if (navPending != null) return "reject"
            if (originReloads >= ORIGIN_MAX_RELOADS) return "reject"
            originReloads += 1
            originReady = false
            originFailed = false
            originLoaded = false
            originProbeTries = 0
            pushOriginState("loading")
            runOnUiThread {
                origin.removeCallbacks(originTimeout)
                origin.postDelayed({
                    try {
                        origin.reload()
                    } catch (e: Exception) {
                        originGiveUp()
                    }
                }, 300L)
            }
            return "ok"
        }

        /**
         * One page of the site, fetched by the shell instead of by the page's
         * XHR. An XHR from a page loaded out of the APK cannot set a Referer
         * or an Accept-Language and announces itself with "Origin: null"; the
         * site's search route answers exactly that with its block page while
         * the home page loads. This sends a browser's headers, keeps the one
         * cookie jar, and answers window.Net.onNative(id, status, body).
         */
        @JavascriptInterface
        fun netFetch(url: String?, id: String?) {
            val tag = id ?: return
            if (url.isNullOrBlank() || !url.startsWith("http")) {
                jsNet(tag, 0, "")
                return
            }
            Thread { fetchPage(url, tag) }.start()
        }

        /* ---------- what only the shell knows ---------- */

        /**
         * The device, the build and the request identity the diagnostics
         * report prints. Answers at once: nothing here touches the network.
         */
        @JavascriptInterface
        fun diagInfo(): String {
            return try {
                val info = JSONObject()
                /* what the shell put into the WebView: the same identity the
                 * page reports, readable without touching WebSettings from a
                 * background thread */
                info.put("ua", UA_DESKTOP)
                info.put("referer", "https://anime3rb.com/")
                info.put("app", appVersion())
                info.put("build", buildTag())
                info.put("device", deviceLine())
                val bridge = if (originReady) "ready" else (if (originFailed) "failed" else "busy")
                info.put("proxy", ProxyService.PORT.toString() +
                    " · service " + (if (ProxyService.running) "running" else "stopped") +
                    " · bridge " + bridge +
                    " · battery: طفي تحسين البطارية")
                info.toString()
            } catch (e: Exception) {
                ""
            }
        }

        /**
         * HEAD, then a 0-0 byte GET, on its own thread, with the same Referer
         * and desktop UA every media request carries. Answers
         * window.Diag.onProbe(id, json).
         */
        @JavascriptInterface
        fun diagProbe(url: String?, id: String?) {
            val tag = id ?: return
            if (url.isNullOrBlank()) {
                jsDiag("onProbe", tag, " {}")
                return
            }
            Thread {
                val result = probe(url)
                jsDiag("onProbe", tag, " " + result)
            }.start()
        }

        /**
         * The top tier in a real ExoPlayer for 8 s, answering READY with the
         * frame size, stall when it never gets there, or the error code and
         * message. A throwaway player: the screen is untouched.
         */
        @JavascriptInterface
        fun diagExo(url: String?, id: String?) {
            val tag = id ?: return
            if (url.isNullOrBlank()) {
                jsDiag("onExo", tag, " " + jsString("error no-url"))
                return
            }
            runOnUiThread { startExoTest(url, tag) }
        }

        /** The whole report as a file in the app's own folder, for adb. */
        @JavascriptInterface
        fun diagSave(text: String?, id: String?) {
            val tag = id ?: return
            Thread {
                val answer = try {
                    val dir = getExternalFilesDir(null) ?: filesDir
                    val file = File(dir, "anime3rb-diag.txt")
                    file.writeText(text ?: "", Charsets.UTF_8)
                    file.absolutePath
                } catch (e: Exception) {
                    ""
                }
                jsDiag("onSaved", tag, " " + jsString(answer))
            }.start()
        }

        /** The نسخ button. Returns "ok" or "fail" straight away. */
        @JavascriptInterface
        fun diagCopy(text: String?): String {
            return try {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("anime3rb-diag", text ?: ""))
                "ok"
            } catch (e: Exception) {
                "fail"
            }
        }
    }

    /* ---------- the phone as the TV's proxy ---------- */

    /**
     * Port 8081 on the LAN, for the TV: the TV's own engine cannot pass the
     * site's challenge, the bridge inside this phone can. The proxy asks the
     * bridge for a page and hands the answer back to the TV untouched - a
     * refusal stays a refusal, so the TV's own ladder decides what to do next.
     */
    private fun startProxy() {
        val host = object : PageProxy.Host {
            override fun ready(): Boolean = originReady && navPending == null

            override fun page(id: String, url: String, callback: (Int, String) -> Unit) {
                proxyPending[id] = callback
                if (originAllowed(url) && originReady && navPending == null) {
                    runOnUiThread { evalOriginFetch(url, id) }
                } else {
                    /* The player page lives on video.vid3rb.com, a host the
                     * bridge cannot fetch from inside the site: the shell's
                     * own client, with this app's cookies and headers. */
                    Thread {
                        val (status, body) = fetchPageSync(url)
                        val waiting = proxyPending.remove(id)
                        if (waiting != null) {
                            proxyWatch.remove(id)?.let { origin.removeCallbacks(it) }
                            waiting(status, body)
                        }
                    }.start()
                }
                val late = Runnable {
                    val waiting = proxyPending.remove(id)
                    if (waiting != null) waiting(0, "")
                }
                proxyWatch[id] = late
                origin.postDelayed(late, PROXY_ANSWER_TIMEOUT_MS)
            }

            override fun headers(url: String): Map<String, String> = mediaHeaders(url)

            override fun note(line: String) {
                runOnUiThread {
                    try {
                        debugLine.text = line
                        debugLine.visibility = if (line.isEmpty()) View.GONE else View.VISIBLE
                    } catch (e: Exception) {
                        // the activity is going away
                    }
                }
            }
        }
        proxyHost = host
        ProxyService.attach(host)
        ProxyService.start(this)
    }

    /** Android 13 asks the user once for the proxy's notification; a no
     *  leaves the service running, the notification just stays hidden. */
    private fun requestNotifications() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
                    PackageManager.PERMISSION_GRANTED
                ) {
                    requestPermissions(
                        arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                        REQ_NOTIFICATIONS
                    )
                }
            } catch (e: Exception) {
                // the system refused to ask; the service runs anyway
            }
        }
    }

    /** The headers a media request carries: the desktop UA, the site's
     *  Referer, and the cookies the site gave this app. */
    private fun mediaHeaders(url: String): Map<String, String> {
        val out = HashMap<String, String>()
        out["User-Agent"] = UA_DESKTOP
        out["Referer"] = "https://anime3rb.com/"
        out["Accept"] = "video/*,*/*;q=0.8"
        try {
            val request: MutableMap<String, List<String>> = HashMap()
            val jar = cookies.get(URI(url), request)
            val cookie = jar["Cookie"]
            if (cookie != null && cookie.isNotEmpty()) out["Cookie"] = cookie.joinToString("; ")
        } catch (e: Exception) {
            // no cookies for this URL: the request goes as it is
        }
        return out
    }

    /**
     * One page the way the bridge's own client asks for it, on the calling
     * thread: the desktop UA, a Referer, an Accept-Language, redirects
     * followed, the shared cookie jar. A refusal still returns its body so the
     * TV can tell a wall from a blank.
     */
    private fun fetchPageSync(url: String): Pair<Int, String> {
        var status = 0
        var body = ""
        var open: HttpURLConnection? = null
        try {
            val c = URL(url).openConnection() as HttpURLConnection
            open = c
            c.requestMethod = "GET"
            c.instanceFollowRedirects = true
            c.connectTimeout = PAGE_TIMEOUT_MS
            c.readTimeout = PAGE_TIMEOUT_MS
            c.setRequestProperty("User-Agent", UA_DESKTOP)
            c.setRequestProperty("Referer", "https://anime3rb.com/")
            c.setRequestProperty(
                "Accept",
                "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"
            )
            c.setRequestProperty("Accept-Language", "ar,en;q=0.8")
            c.connect()
            status = c.responseCode
            val stream = if (status in 200..299) c.inputStream else c.errorStream
            body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        } catch (e: Exception) {
            status = 0
            body = ""
        } finally {
            try {
                open?.disconnect()
            } catch (ignored: Exception) {
                // nothing to close
            }
        }
        if (body.length > MAX_PAGE_CHARS) body = body.substring(0, MAX_PAGE_CHARS)
        return Pair(status, body)
    }

    /* ---------- the hidden WebView's own interface ---------- */

    /** What the bridge WebView answers with: its probe, and one fetched page. */
    private inner class OriginBridge {

        @JavascriptInterface
        fun onProbe(status: Int) {
            runOnUiThread { originProbeAnswer(status) }
        }

        /** A stage the navigation went through, for the debug line. */
        @JavascriptInterface
        fun onStage(text: String?) {
            val line = text ?: return
            if (line.isNotBlank() && navStages.size < 8 && !navStages.contains(line)) {
                navStages.add(line)
            }
            jsOriginStage(line)
        }

        /** fetch(url) answered: the status and the whole body, as text. */
        @JavascriptInterface
        fun onFetch(id: String?, status: Int, body: String?) {
            val tag = id ?: return
            var text = body ?: ""
            if (text.length > MAX_PAGE_CHARS) text = text.substring(0, MAX_PAGE_CHARS)
            /* A page the TV asked for through the proxy is answered to the
             * socket that is waiting on it, not to the app's own page. */
            val waiting = proxyPending.remove(tag)
            if (waiting != null) {
                proxyWatch.remove(tag)?.let { origin.removeCallbacks(it) }
                waiting(status, text)
                return
            }
            jsOriginFetch(tag, status, text)
        }
    }

    /* ---------- the hidden WebView's life ---------- */

    private fun loadOrigin() {
        originLoaded = false
        originProbeTries = 0
        try {
            origin.loadUrl(SITE_URL)
        } catch (e: Exception) {
            originGiveUp()
            return
        }
        origin.removeCallbacks(originTimeout)
        origin.postDelayed(originTimeout, ORIGIN_PAGE_TIMEOUT_MS)
    }

    /**
     * Has the bridge a real page? The probe is the answer: a fetch from the
     * site's own document, with the site's cookies, that the site answers 200.
     * A wall or no answer gets three tries (the challenge's own JavaScript may
     * still be running), then one reload of the bridge, then the bridge is
     * declared dead and every fetch goes the native way.
     */
    private fun probeOrigin() {
        if (originReady || originFailed) return
        val script = "(function(){try{fetch(" + jsString(SITE_URL) + "," +
            "{credentials:'include',cache:'no-store',headers:{" +
            "'Accept':'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'," +
            "'Accept-Language':'ar,en;q=0.8'}})" +
            ".then(function(r){A3Origin.onProbe(r.status)})" +
            ".catch(function(e){A3Origin.onProbe(0)});" +
            "}catch(e){A3Origin.onProbe(-1)}})()"
        try {
            origin.evaluateJavascript(script, null)
        } catch (e: Exception) {
            originGiveUp()
        }
    }

    private fun originProbeAnswer(status: Int) {
        if (originReady || originFailed) return
        if (status in 200..299) {
            originReady = true
            originFailed = false
            origin.removeCallbacks(originTimeout)
            pushOriginState("ready")
            return
        }
        originProbeTries += 1
        if (originProbeTries <= 3) {
            origin.postDelayed({
                if (!originReady && !originFailed) probeOrigin()
            }, ORIGIN_PROBE_DELAY_MS)
            return
        }
        if (originReloads < ORIGIN_MAX_RELOADS) {
            originReloads += 1
            originReady = false
            originProbeTries = 0
            originLoaded = false
            pushOriginState("loading")
            origin.postDelayed({
                try {
                    origin.reload()
                } catch (e: Exception) {
                    originGiveUp()
                }
            }, 500L)
            return
        }
        originGiveUp()
    }

    private fun originGiveUp() {
        if (originReady || originFailed) return
        originFailed = true
        pushOriginState("failed")
    }

    private fun pushOriginState(state: String) {
        js("window.Origin && window.Origin.onState(" + jsString(state) + ")")
    }

    private fun jsOriginNav(id: String, status: Int, body: String, stages: List<String>) {
        js("window.Origin && window.Origin.onNav(" + jsString(id) + "," + status + "," +
            jsString(body) + "," + jsString(jsArray(stages)) + ")")
    }

    private fun jsOriginStage(text: String) {
        js("window.Origin && window.Origin.onStage(" + jsString(text) + ")")
    }

    /** Short strings as one JSON array literal, for a JS argument. */
    private fun jsArray(items: List<String>): String {
        val out = JSONArray()
        for (item in items) out.put(item)
        return out.toString()
    }

    private fun jsOriginFetch(id: String, status: Int, body: String) {
        js("window.Origin && window.Origin.onFetch(" + jsString(id) + "," + status + "," +
            jsString(body) + ")")
    }

    /** The site's own host only: any other host would be answered by CORS. */
    private fun originAllowed(url: String): Boolean {
        return try {
            val host = Uri.parse(url).host?.lowercase(Locale.ROOT) ?: return false
            host == "anime3rb.com" || host == "www.anime3rb.com"
        } catch (e: Exception) {
            false
        }
    }

    /**
     * One page as a document: a hidden iframe inside the site's own document,
     * read back once it loads. Same origin, so its DOM is readable; a wall or
     * a challenge reads back as itself and the page decides what it is.
     */
    private fun evalOriginDoc(url: String, id: String) {
        val tag = jsString(id)
        val script = "(function(){try{" +
            "var f=document.createElement('iframe');" +
            "f.style.cssText='position:absolute;left:-9999px;top:0;width:412px;height:900px;border:0;opacity:0;';" +
            "var done=false;" +
            "function finish(status,html){if(done){return;}done=true;" +
            "try{if(f.parentNode){f.parentNode.removeChild(f);}}catch(e){}" +
            "A3Origin.onFetch(" + tag + ",status,html||'');}" +
            "f.onload=function(){var h='';" +
            "try{h=f.contentDocument&&f.contentDocument.documentElement?f.contentDocument.documentElement.outerHTML:'';}catch(e){h='';}" +
            "finish(h?200:0,h);};" +
            "f.onerror=function(){finish(0,'');};" +
            "setTimeout(function(){finish(0,'');},12000);" +
            "f.setAttribute('src'," + jsString(url) + ");" +
            "document.documentElement.appendChild(f);" +
            "}catch(e){A3Origin.onFetch(" + tag + ",0,'')}})()"
        try {
            origin.evaluateJavascript(script, null)
        } catch (e: Exception) {
            jsOriginFetch(id, 0, "")
        }
    }

    /**
     * Send the bridge to one URL and read the document it lands on.
     *
     * The bridge leaves the site's home page for this, so its state goes back
     * to "loading" until the navigation answers and the home page is back:
     * every fetch that arrives in between waits for it instead of being told
     * the bridge is broken.
     */
    private fun startOriginNav(url: String, id: String) {
        navPending = id
        navAnswered = false
        navPages = 0
        navStages.clear()
        originReady = false
        originLoaded = false
        pushOriginState("loading")
        origin.removeCallbacks(originNavTimeout)
        origin.postDelayed(originNavTimeout, ORIGIN_NAV_TIMEOUT_MS)
        try {
            origin.loadUrl(url)
        } catch (e: Exception) {
            navStages.add("nav failed")
            finishOriginNav(0, "", navStages.toList())
        }
    }

    /**
     * Read the document the bridge landed on.
     *
     * A real page is answered at once, after a beat so the page's own scripts
     * finish, once it carries results. A Cloudflare interstitial is polled for
     * up to ten seconds while its own JavaScript runs - the browser engine
     * answering the challenge is the whole point of this WebView - and the
     * page that follows is what is read. Ten seconds on a challenge answers the
     * challenge itself as a 503, so the app can name that stage instead of
     * hanging on it.
     */
    private fun readOriginNav() {
        val id = navPending ?: return
        val tag = jsString(id)
        val stages = jsArray(navStages.toList())
        val script = "(function(){try{" +
            "var t0=Date.now(),beat=0,seen=false;" +
            "function html(){try{return document.documentElement?document.documentElement.outerHTML:''}catch(e){return ''}}" +
            "function wall(h){if(!h){return true;}" +
            "var marks=['cf-challenge','challenge-platform','cf_chl','cf-browser-verification'," +
            "'Just a moment','Checking your browser','Attention Required','__cf_chl'," +
            "'الموقع حجب الطلب','حجب الطلب'];" +
            "for(var i=0;i<marks.length;i++){if(h.indexOf(marks[i])!==-1){return true;}}" +
            "if(h.length<1200&&h.indexOf('<script')!==-1&&h.indexOf('</html>')!==-1){return true;}" +
            "return false;}" +
            "function results(h){return /\\/titles\\//.test(h)||/نتائج البحث/.test(h);}" +
            "function stage(s){try{A3Origin.onStage(s)}catch(e){}}" +
            "function answer(st,h){try{A3Origin.onNav(" + tag + ",st,h||''," + stages + ")}catch(e){}}" +
            "function tick(){var h=html();" +
            "if(wall(h)){if(!seen){seen=true;stage('interstitial');}" +
            "if(Date.now()-t0>" + ORIGIN_NAV_CHALLENGE_MS + "){return answer(503,h);}" +
            "return setTimeout(tick,500);}" +
            "if(!beat){beat=1;return setTimeout(tick,250);}" +
            "if(!results(h)){if(Date.now()-t0>" + ORIGIN_NAV_CHALLENGE_MS + "){return answer(200,h);}" +
            "return setTimeout(tick,500);}" +
            "stage('results '+Math.round((Date.now()-t0)/100)/10+'s');" +
            "answer(200,h);}" +
            "setTimeout(tick,50);" +
            "}catch(e){A3Origin.onNav(" + tag + ",0,''," + stages + ")}})()"
        try {
            origin.evaluateJavascript(script, null)
        } catch (e: Exception) {
            finishOriginNav(0, "", navStages.toList())
        }
    }

    /** One navigation answer, once: to the page, then the bridge goes home. */
    private fun finishOriginNav(status: Int, body: String, stages: List<String>) {
        if (navAnswered) return
        val id = navPending ?: return
        navAnswered = true
        navPending = null
        origin.removeCallbacks(originNavTimeout)
        var text = body
        if (text.length > MAX_PAGE_CHARS) text = text.substring(0, MAX_PAGE_CHARS)
        jsOriginNav(id, status, text, stages)
        restoreOriginHome()
    }

    /**
     * The bridge goes back to the site's own home after a navigation, so every
     * later fetch is answered from a warm page again, with the same cookies.
     * Its state is "loading" until the probe says otherwise.
     */
    private fun restoreOriginHome() {
        originReady = false
        originFailed = false
        originLoaded = false
        originProbeTries = 0
        pushOriginState("loading")
        origin.postDelayed({
            try {
                origin.loadUrl(SITE_URL)
            } catch (e: Exception) {
                originGiveUp()
            }
        }, 200L)
    }

    /** One page, fetched by the bridge: fetch() from the site's own document. */
    private fun evalOriginFetch(url: String, id: String) {
        val script = "(function(){try{" +
            "fetch(" + jsString(url) + ",{credentials:'include',cache:'no-store',headers:{" +
            "'Accept':'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'," +
            "'Accept-Language':'ar,en;q=0.8'}})" +
            ".then(function(r){return r.text().then(function(b){A3Origin.onFetch(" +
            jsString(id) + ",r.status,b)})})" +
            ".catch(function(e){A3Origin.onFetch(" + jsString(id) + ",0,'')});" +
            "}catch(e){A3Origin.onFetch(" + jsString(id) + ",0,'')}})()"
        try {
            origin.evaluateJavascript(script, null)
        } catch (e: Exception) {
            jsOriginFetch(id, 0, "")
        }
    }

    /* ---------- the diagnostics report's shell side ---------- */

    private fun jsDiag(method: String, id: String, valueJson: String) {
        js("window.Diag && window.Diag.$method(" + jsString(id) + "," + valueJson + ")")
    }

    /* The page's Net.onNative(id, status, body): one fetched page, back into
     * the app's network layer. */
    private fun jsNet(id: String, status: Int, body: String) {
        js("window.Net && window.Net.onNative(" + jsString(id) + "," + status + "," + jsString(body) + ")")
    }

    /**
     * One page as a browser asks for it: the desktop UA the app already sends,
     * a Referer, an Accept and an Accept-Language, redirects followed, the
     * shared cookie jar, and the body read as UTF-8. A refusal still returns
     * its body, so the page can tell a wall from a blank.
     */
    private fun fetchPage(url: String, id: String) {
        var status = 0
        var body = ""
        var open: HttpURLConnection? = null
        try {
            val c = URL(url).openConnection() as HttpURLConnection
            open = c
            c.requestMethod = "GET"
            c.instanceFollowRedirects = true
            c.connectTimeout = PAGE_TIMEOUT_MS
            c.readTimeout = PAGE_TIMEOUT_MS
            c.setRequestProperty("User-Agent", UA_DESKTOP)
            c.setRequestProperty("Referer", "https://anime3rb.com/")
            c.setRequestProperty(
                "Accept",
                "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"
            )
            c.setRequestProperty("Accept-Language", "ar,en;q=0.8")
            c.connect()
            status = c.responseCode
            val stream = if (status in 200..299) c.inputStream else c.errorStream
            body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        } catch (e: Exception) {
            status = 0
            body = ""
        } finally {
            try {
                open?.disconnect()
            } catch (ignored: Exception) {
                // nothing to close
            }
        }
        if (body.length > MAX_PAGE_CHARS) body = body.substring(0, MAX_PAGE_CHARS)
        jsNet(id, status, body)
    }

    /** A TV box has no touchscreen and says it is leanback (or a television);
     *  everything else types with its system keyboard. */
    private fun isTelevision(): Boolean {
        return try {
            val pm = packageManager
            val bigScreen = pm.hasSystemFeature("android.software.leanback") ||
                pm.hasSystemFeature("android.hardware.type.television")
            val touch = pm.hasSystemFeature("android.hardware.touchscreen")
            bigScreen && !touch
        } catch (e: Exception) {
            false
        }
    }

    private fun appVersion(): String {
        return try {
            val info = packageManager.getPackageInfo(packageName, 0)
            val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
            (info.versionName ?: "?") + " (" + code + ")"
        } catch (e: Exception) {
            ""
        }
    }

    /* The workflow stamps app/src/main/assets/build-info.txt with the release
     * tag before it builds, so the report names the exact APK it came from. */
    private fun buildTag(): String {
        return try {
            val text = assets.open("build-info.txt").bufferedReader().use { it.readText() }
            for (line in text.split("\n")) {
                val trimmed = line.trim()
                if (trimmed.startsWith("tag=")) return trimmed.substring(4)
            }
            ""
        } catch (e: Exception) {
            ""
        }
    }

    private fun deviceLine(): String {
        val maker = Build.MANUFACTURER ?: ""
        val model = Build.MODEL ?: ""
        val name = if (model.lowercase(Locale.ROOT).startsWith(maker.lowercase(Locale.ROOT))) {
            model
        } else {
            (maker + " " + model).trim()
        }
        return name + " · Android " + Build.VERSION.RELEASE + " (sdk " + Build.VERSION.SDK_INT + ")"
    }

    /**
     * One URL, the way the player asks for it: HEAD first (no body, no
     * preflight), then a 0-0 byte GET when HEAD is refused or says nothing
     * useful. The answer is the status, the content type and the size.
     */
    private fun probe(url: String): String {
        var status = 0
        var type = ""
        var bytes = -1L
        var method = "HEAD"
        var error = ""

        fun ask(verb: String, range: Boolean): Boolean {
            var open: HttpURLConnection? = null
            return try {
                val c = URL(url).openConnection() as HttpURLConnection
                open = c
                c.requestMethod = verb
                c.instanceFollowRedirects = true
                c.connectTimeout = DIAG_EXO_MS.toInt() + 0
                c.readTimeout = DIAG_HTTP_TIMEOUT_MS
                c.setRequestProperty("User-Agent", UA_DESKTOP)
                c.setRequestProperty("Referer", "https://anime3rb.com/")
                c.setRequestProperty("Accept", "video/mp4,video/*;q=0.9,*/*;q=0.5")
                c.setRequestProperty("Accept-Language", "ar,en;q=0.8")
                if (range) c.setRequestProperty("Range", "bytes=0-0")
                c.connect()
                status = c.responseCode
                type = c.getHeaderField("Content-Type") ?: ""
                bytes = c.getHeaderField("Content-Length")?.toLongOrNull() ?: -1L
                if (range) {
                    val rangeHeader = c.getHeaderField("Content-Range") ?: ""
                    val total = Regex("/(\\d+)$").find(rangeHeader)
                    if (total != null) {
                        bytes = total.groupValues[1].toLongOrNull() ?: bytes
                    }
                }
                method = verb
                true
            } catch (e: Exception) {
                error = e.javaClass.simpleName + ": " + (e.message ?: "")
                false
            } finally {
                try {
                    open?.disconnect()
                } catch (ignored: Exception) {
                    // nothing to close
                }
            }
        }

        val headOk = ask("HEAD", false)
        if (!headOk || status >= 400) {
            ask("GET", true)
        }

        return try {
            val json = JSONObject()
            json.put("status", status)
            json.put("contentType", type)
            json.put("bytes", bytes)
            json.put("method", method)
            if (error.isNotEmpty()) json.put("error", error)
            json.toString()
        } catch (e: Exception) {
            "{}"
        }
    }

    private fun startExoTest(url: String, id: String) {
        stopExoTest()
        val player = try {
            ExoPlayer.Builder(this)
                .setMediaSourceFactory(DefaultMediaSourceFactory(SiteDataSource.Factory(this)))
                .build()
        } catch (e: Exception) {
            jsDiag("onExo", id, " " + jsString("error open " + (e.message ?: "")))
            return
        }
        diagPlayer = player
        player.volume = 0f

        var settled = false
        val handler = Handler(Looper.getMainLooper())

        fun report(text: String) {
            if (settled) return
            settled = true
            try {
                handler.removeCallbacksAndMessages(null)
            } catch (ignored: Exception) {
                // already gone
            }
            try {
                player.release()
            } catch (ignored: Exception) {
                // already gone
            }
            if (diagPlayer === player) diagPlayer = null
            jsDiag("onExo", id, " " + jsString(text))
        }

        handler.postDelayed({ report("stall") }, DIAG_EXO_MS)

        player.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState != Player.STATE_READY) return
                var width = 0
                var height = 0
                try {
                    width = player.videoSize.width
                    height = player.videoSize.height
                } catch (e: Exception) {
                    // a stream that reports no frame yet
                }
                report("READY " + width + "x" + height)
            }

            override fun onPlayerError(error: PlaybackException) {
                val code = error.errorCodeName.replace("ERROR_CODE_", "")
                val cause = error.cause?.message ?: ""
                report("error " + code + (if (cause.isBlank()) "" else " " + cause))
            }
        })

        try {
            player.setMediaItem(MediaItem.fromUri(url))
            player.prepare()
            player.playWhenReady = true
        } catch (e: Exception) {
            report("error open " + (e.message ?: ""))
        }
    }

    private fun stopExoTest() {
        val player = diagPlayer ?: return
        diagPlayer = null
        try {
            player.release()
        } catch (e: Exception) {
            // already gone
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

        /**
         * The spec this request opened with, held for as long as the request
         * is open. Media3's own close() reads it back, and its own close() on a
         * source that never opened throws
         *   'Attempt to invoke virtual method boolean DataSpec.isFlagSet(int)
         *    on a null object reference'
         * - the crash his diagnostics caught. So a close here only ever closes
         * an inner source that opened, and open() sets the flag only after the
         * inner open came back.
         */
        @Volatile private var opened = false
        @Volatile private var spec: DataSpec? = null

        override fun open(dataSpec: DataSpec): Long {
            transferInitializing(dataSpec)
            spec = dataSpec
            opened = false
            val length = try {
                inner.open(withSiteCookies(dataSpec))
            } catch (e: Exception) {
                spec = null
                throw e
            }
            opened = true
            val type = contentType()
            if (type.isNotEmpty() && isNotVideo(type)) {
                closeQuietly()
                throw IOException("content-type " + type + " (not video)")
            }
            transferStarted(dataSpec)
            return length
        }

        /** A body that is a page, a wall or an image is not a video, and
         *  playing it is the black picture he photographed. */
        private fun isNotVideo(type: String): Boolean {
            val t = type.lowercase(Locale.ROOT)
            if (t.isEmpty()) return false
            if (t.startsWith("video/") || t.startsWith("audio/")) return false
            if (t.startsWith("application/vnd.apple.mpegurl")) return false
            if (t.startsWith("application/octet-stream")) return false
            return true
        }

        private fun closeQuietly() {
            if (!opened) {
                spec = null
                return
            }
            opened = false
            spec = null
            try {
                inner.close()
            } catch (ignored: Exception) {
                // nothing left to release
            }
        }

        /**
         * A media URL whose token is tied to the session needs the session:
         * the cookies the bridge WebView was given by the site (its clearance
         * cookie included) go on the request, unless ExoPlayer already set a
         * Cookie header of its own.
         */
        private fun withSiteCookies(spec: DataSpec): DataSpec {
            val jar = try {
                WebCookieManager.getInstance()
            } catch (e: Exception) {
                null
            } ?: return spec
            val parts = StringBuilder()
            for (url in MEDIA_COOKIE_URLS) {
                val cookie = try {
                    jar.getCookie(url)
                } catch (e: Exception) {
                    null
                }
                if (!cookie.isNullOrBlank()) {
                    if (parts.isNotEmpty()) parts.append("; ")
                    parts.append(cookie)
                }
            }
            if (parts.isEmpty()) return spec
            val headers = HashMap(spec.httpRequestHeaders)
            for (name in headers.keys) {
                if (name.equals("Cookie", true)) return spec
            }
            headers["Cookie"] = parts.toString()
            return spec.buildUpon().setHttpRequestHeaders(headers).build()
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
            if (!opened) {
                /* Never opened (or already closed): Media3 still calls close,
                 * and closing the inner source here is what crashed it. */
                spec = null
                return
            }
            try {
                closeQuietly()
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
        /* The proxy socket belongs to ProxyService now: detach the bridge and
         * leave the service (and its port) running in the background. */
        proxyHost?.let { ProxyService.detach(it) }
        proxyHost = null
        stopExoTest()
        try {
            exo?.release()
        } catch (e: Exception) {
            // already gone
        }
        exo = null
        try {
            origin.removeCallbacks(originTimeout)
        } catch (e: Exception) {
            // never armed
        }
        try {
            origin.destroy()
        } catch (e: Exception) {
            // already gone
        }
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
