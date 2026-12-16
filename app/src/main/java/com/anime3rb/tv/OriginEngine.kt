package com.anime3rb.tv

import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager as WebCookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import java.net.CookieHandler
import java.net.CookieManager
import java.net.CookiePolicy
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/**
 * The hidden bridge WebView at the site's own address, owned by ProxyService.
 *
 * It used to live in MainActivity, so closing the activity or finishing it
 * took the bridge with it: the proxy socket stayed up but answered
 * `ready:false`. Now the foreground service creates it on the main thread and
 * keeps it for as long as the service runs. The visible page in MainActivity
 * talks to it through the [Listener] while the activity is there; while it is
 * gone the proxy still has the bridge, which is the whole point.
 *
 * Every page fetch goes through a `fetch()` (or a navigation) inside the
 * site's own document, because only a browser engine running the site's own
 * JavaScript passes the challenge the site serves to app traffic.
 */
class OriginEngine(private val context: Context) {

    /** Where the answers go when an activity page is listening. */
    interface Listener {
        fun onState(state: String)
        fun onStage(text: String)
        fun onFetch(id: String, status: Int, body: String)
        fun onNav(id: String, status: Int, body: String, stages: List<String>)
        fun onNote(line: String)
    }

    @Volatile
    var listener: Listener? = null

    private val main = Handler(Looper.getMainLooper())

    private var origin: WebView? = null
    @Volatile private var originReady = false
    @Volatile private var originFailed = false
    @Volatile private var originLoaded = false
    /* when a real page last came through the bridge, and whether the last
     * answer was the site's challenge: /a3/health reads these so "ready"
     * never means just "the socket is up". */
    @Volatile private var lastRealPageAt = 0L
    @Volatile private var lastChallenge = false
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

    /* One proxy request in flight, keyed by the id the proxy made up. */
    private val proxyPending = ConcurrentHashMap<String, (Int, String) -> Unit>()
    private val proxyWatch = ConcurrentHashMap<String, Runnable>()
    private val proxyUrls = ConcurrentHashMap<String, String>()
    /* requests whose challenge is being waited out: id -> url to retry */
    private val challengePending = ConcurrentHashMap<String, String>()
    /* ids that already spent their one retry after the challenge reload */
    private val challengeRetried = ConcurrentHashMap<String, Boolean>()

    /** Create the WebView and load the site. Call on the main thread. */
    fun start() {
        CookieHandler.setDefault(cookieJar)
        buildOrigin()
        loadOrigin()
    }

    /** The service is going away: take the WebView down with it. */
    fun destroy() {
        main.post {
            originReady = false
            originFailed = false
            originLoaded = false
            main.removeCallbacks(originTimeout)
            main.removeCallbacks(originNavTimeout)
            val view = origin
            origin = null
            try {
                view?.destroy()
            } catch (e: Exception) {
                // already gone
            }
        }
    }

    /** ready | failed | loading, as the hidden WebView stands right now. */
    fun state(): String {
        return when {
            originReady -> "ready"
            originFailed -> "failed"
            else -> "loading"
        }
    }

    /** The bridge can answer a page right now. */
    fun isReady(): Boolean =
        originReady && navPending == null && !originFailed && challengePending.isEmpty()

    /**
     * The bridge's own state for the proxy's /a3/health: "ready" only when a
     * real page came through the bridge recently, never just because the
     * socket is up or the last answer was a challenge.
     */
    fun bridgeState(): String {
        if (originFailed) return "failed"
        if (challengePending.isNotEmpty() || lastChallenge) return "challenge"
        if (!originReady || navPending != null) return "loading"
        val age = System.currentTimeMillis() - lastRealPageAt
        if (lastRealPageAt > 0L && age <= BRIDGE_FRESH_MS) return "ready"
        return "loading"
    }

    /**
     * One page, asked for from inside the site's own page: the answer
     * arrives at window.Origin.onFetch(id, status, body). "reject" means
     * this shell will not take it (not http, not the site's host, or the
     * bridge is not up), and the page falls back to the native fetch.
     */
    fun fetch(url: String?, id: String?): String {
        val tag = id ?: return "reject"
        if (url.isNullOrBlank() || !url.startsWith("http")) return "reject"
        if (!allowed(url)) return "reject"
        if (!originReady || navPending != null) return "reject"
        main.post { evalOriginFetch(url, tag) }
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
    fun doc(url: String?, id: String?): String {
        val tag = id ?: return "reject"
        if (url.isNullOrBlank() || !url.startsWith("http")) return "reject"
        if (!allowed(url)) return "reject"
        if (!originReady || navPending != null) return "reject"
        main.post { evalOriginDoc(url, tag) }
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
    fun nav(url: String?, id: String?): String {
        val tag = id ?: return "reject"
        if (url.isNullOrBlank() || !url.startsWith("http")) return "reject"
        if (!allowed(url)) return "reject"
        if (!originReady) return "reject"
        if (navPending != null) return "reject"
        main.post { startOriginNav(url, tag) }
        return "ok"
    }

    /** Reload the bridge once, after a fetch came back refused. */
    fun reload(): String {
        if (navPending != null) return "reject"
        if (originReloads >= ORIGIN_MAX_RELOADS) return "reject"
        originReloads += 1
        originReady = false
        originFailed = false
        originLoaded = false
        originProbeTries = 0
        listener?.onState("loading")
        main.post {
            main.removeCallbacks(originTimeout)
            main.postDelayed({
                try {
                    val view = origin
                    if (view == null) {
                        rebuildOrigin()
                    } else {
                        view.reload()
                    }
                } catch (e: Exception) {
                    originGiveUp()
                }
            }, 300L)
        }
        return "ok"
    }

    /** One page the TV asked the proxy for: the bridge for the site's own
     *  host, the shell's own client for the player host (video.vid3rb.com is
     *  not the bridge's host). A challenge body the bridge returns is retried
     *  once after a reload, and answered 503 {"challenge":true} when it stays
     *  a challenge, never handed to the TV as a page. */
    fun requestPage(id: String, url: String, callback: (Int, String) -> Unit) {
        proxyPending[id] = callback
        proxyUrls[id] = url
        if (allowed(url)) {
            if (originReady && navPending == null && challengePending.isEmpty()) {
                main.post { evalOriginFetch(url, id) }
            } else {
                answerProxy(id, 503, "{\"ready\":false}")
                return
            }
        } else {
            /* The player page lives on video.vid3rb.com, a host the bridge
             * cannot fetch from inside the site: the shell's own client,
             * with this app's cookies and headers. */
            Thread {
                val (status, body) = fetchPageSync(url)
                answerProxy(id, status, body)
            }.start()
        }
        val late = Runnable {
            if (proxyPending.containsKey(id)) answerProxy(id, 0, "")
        }
        proxyWatch[id] = late
        main.postDelayed(late, PROXY_ANSWER_TIMEOUT_MS)
    }

    /** One proxy answer, once: the waiting socket gets it and every map drops
     *  the request. */
    private fun answerProxy(id: String, status: Int, body: String) {
        val waiting = proxyPending.remove(id) ?: return
        proxyWatch.remove(id)?.let { main.removeCallbacks(it) }
        proxyUrls.remove(id)
        challengePending.remove(id)
        challengeRetried.remove(id)
        waiting(status, body)
    }

    /** The headers a media request carries: the desktop UA, the site's
     *  Referer, and the cookies the site gave this app. */
    fun mediaHeaders(url: String): Map<String, String> {
        val out = HashMap<String, String>()
        out["User-Agent"] = UA_DESKTOP
        out["Referer"] = "https://anime3rb.com/"
        out["Accept"] = "video/*,*/*;q=0.8"
        try {
            val request: MutableMap<String, List<String>> = HashMap()
            val jar = cookieJar.get(URI(url), request)
            val cookie = jar["Cookie"]
            if (cookie != null && cookie.isNotEmpty()) out["Cookie"] = cookie.joinToString("; ")
        } catch (e: Exception) {
            // no cookies for this URL: the request goes as it is
        }
        return out
    }

    /** One line for the debug line under the video. */
    fun note(line: String) {
        listener?.onNote(line)
    }

    /**
     * One page the way the bridge's own client asks for it, on the calling
     * thread: the desktop UA, a Referer, an Accept-Language, redirects
     * followed, the shared cookie jar. A refusal still returns its body so
     * the TV can tell a wall from a blank.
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
        fun onProbe(status: Int, real: Boolean) {
            main.post { originProbeAnswer(status, real) }
        }

        /** The reloaded home page is real again: the challenge cleared. */
        @JavascriptInterface
        fun onCleared(id: String?, ok: Boolean) {
            val tag = id ?: return
            if (!ok) return
            main.post {
                val url = challengePending.remove(tag) ?: return@post
                if (!proxyPending.containsKey(tag)) return@post
                lastChallenge = false
                lastRealPageAt = System.currentTimeMillis()
                originReady = true
                originFailed = false
                originLoaded = true
                pushOriginState("ready")
                evalOriginFetch(url, tag)
            }
        }

        /** A stage the navigation went through, for the debug line. */
        @JavascriptInterface
        fun onStage(text: String?) {
            val line = text ?: return
            if (line.isNotBlank() && navStages.size < 8 && !navStages.contains(line)) {
                navStages.add(line)
            }
            listener?.onStage(line)
        }

        /** fetch(url) answered: the status and the whole body, as text. */
        @JavascriptInterface
        fun onFetch(id: String?, status: Int, body: String?) {
            val tag = id ?: return
            var text = body ?: ""
            if (text.length > MAX_PAGE_CHARS) text = text.substring(0, MAX_PAGE_CHARS)
            /* A page the TV asked for through the proxy is answered to the
             * socket that is waiting on it, not to the app's own page. */
            if (proxyPending.containsKey(tag)) {
                handleProxyFetch(tag, status, text)
                return
            }
            listener?.onFetch(tag, status, text)
        }

        /** The document the bridge navigated to, read back by readOriginNav. */
        @JavascriptInterface
        fun onNav(id: String?, status: Int, body: String?, stages: String?) {
            val tag = id ?: return
            val list = parseStages(stages)
            main.post {
                if (navPending != tag || navAnswered) return@post
                val picked = if (list.isNotEmpty()) list else navStages.toList()
                finishOriginNav(status, body ?: "", picked)
            }
        }
    }

    private fun parseStages(text: String?): List<String> {
        val out = mutableListOf<String>()
        if (text.isNullOrBlank()) return out
        try {
            val arr = JSONArray(text)
            for (i in 0 until arr.length()) {
                val item = arr.optString(i, "")
                if (item.isNotEmpty()) out.add(item)
            }
        } catch (e: Exception) {
            // not a stage list
        }
        return out
    }

    /**
     * A page the TV asked for, answered by the bridge: a real page updates
     * the freshness stamp the health route reads; a challenge body reloads
     * the bridge to the site's home, waits for the challenge to clear, then
     * retries the fetch once.
     */
    private fun handleProxyFetch(id: String, status: Int, body: String) {
        val wall = looksLikeChallenge(body)
        if (status in 200..299 && body.isNotEmpty() && !wall) {
            lastRealPageAt = System.currentTimeMillis()
            lastChallenge = false
            answerProxy(id, status, body)
            return
        }
        if (wall || status == 403 || status == 429 || status == 503) {
            startChallengeRecovery(id)
            return
        }
        answerProxy(id, status, body)
    }

    /**
     * The bridge returned a challenge. Reload it to https://anime3rb.com/
     * and poll until that page is real again (up to 12 s), then retry the
     * page once; a second challenge answers 503 {"challenge":true}.
     */
    private fun startChallengeRecovery(id: String) {
        if (!proxyPending.containsKey(id)) return
        val url = proxyUrls[id] ?: ""
        if (url.isBlank() || !allowed(url)) {
            answerProxy(id, 503, "{\"challenge\":true}")
            return
        }
        if (challengeRetried.put(id, true) != null) {
            lastChallenge = true
            note("proxy challenge")
            answerProxy(id, 503, "{\"challenge\":true}")
            return
        }
        lastChallenge = true
        note("proxy challenge")
        challengePending[id] = url
        pushOriginState("loading")
        main.post {
            main.removeCallbacks(originTimeout)
            originReady = false
            originFailed = false
            originLoaded = false
            originProbeTries = 0
            try {
                val view = origin
                if (view == null) rebuildOrigin() else view.loadUrl(SITE_URL)
            } catch (e: Exception) {
                finishChallenge(id)
            }
        }
        pollChallenge(id, System.currentTimeMillis() + CHALLENGE_WAIT_MS)
    }

    private fun pollChallenge(id: String, deadline: Long) {
        main.postDelayed({
            if (!challengePending.containsKey(id) || !proxyPending.containsKey(id)) return@postDelayed
            if (System.currentTimeMillis() >= deadline) {
                finishChallenge(id)
                return@postDelayed
            }
            val marks = jsArray(CHALLENGE_MARKS.toList())
            val script = "(function(){try{" +
                "var h=document.documentElement?document.documentElement.outerHTML:'';" +
                "var grid=h.indexOf('/titles/')!==-1||h.indexOf('/episode/')!==-1;" +
                "var marks=" + marks + ";var wall=false;" +
                "for(var i=0;i<marks.length;i++){if(h.indexOf(marks[i])!==-1){wall=true;break;}}" +
                "A3Origin.onCleared(" + jsString(id) + ",grid&&!wall);" +
                "}catch(e){A3Origin.onCleared(" + jsString(id) + ",false)}})()"
            try {
                origin?.evaluateJavascript(script, null)
            } catch (e: Exception) {
                finishChallenge(id)
                return@postDelayed
            }
            pollChallenge(id, deadline)
        }, CHALLENGE_POLL_MS)
    }

    private fun finishChallenge(id: String) {
        if (challengePending.remove(id) == null) return
        lastChallenge = true
        note("proxy challenge")
        answerProxy(id, 503, "{\"challenge\":true}")
        restoreOriginHome()
    }

    /* ---------- the hidden WebView's life ---------- */

    /** Create the hidden WebView. Call on the main thread. */
    @Suppress("SetJavaScriptEnabled", "DEPRECATION")
    private fun buildOrigin() {
        /* The bridge: 1x1 px, never focused, never touched. It is a real page
         * at the site's own address, so it holds the site's cookies and passes
         * what a browser passes. It lives in the service, not in a window. */
        val view = WebView(context)
        origin = view
        view.setBackgroundColor(Color.BLACK)
        view.settings.apply {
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
        view.isFocusable = false
        try {
            WebCookieManager.getInstance().setAcceptCookie(true)
            WebCookieManager.getInstance().setAcceptThirdPartyCookies(view, true)
        } catch (e: Exception) {
            // an old WebView with no per-view cookie switch
        }
        view.webViewClient = object : WebViewClient() {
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
                if (challengePending.isNotEmpty()) return
                originLoaded = true
                originProbeTries = 1
                if (!originReady && !originFailed) probeOrigin()
            }

            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                /* The renderer died: make a fresh bridge and load the site
                 * again instead of leaving the service with a dead WebView. */
                rebuildOrigin()
                return true
            }
        }
        view.webChromeClient = WebChromeClient()
        view.addJavascriptInterface(OriginBridge(), ORIGIN_JS)
    }

    /** Throw away a dead bridge and build a fresh one. Main thread only. */
    private fun rebuildOrigin() {
        originReady = false
        originFailed = false
        originLoaded = false
        originProbeTries = 0
        main.removeCallbacks(originTimeout)
        main.removeCallbacks(originNavTimeout)
        val old = origin
        origin = null
        try {
            old?.destroy()
        } catch (e: Exception) {
            // already gone
        }
        listener?.onState("loading")
        try {
            buildOrigin()
            loadOrigin()
        } catch (e: Exception) {
            originFailed = true
            listener?.onState("failed")
        }
    }

    /** Main thread only. */
    private fun loadOrigin() {
        originLoaded = false
        originProbeTries = 0
        val view = origin
        if (view == null) {
            rebuildOrigin()
            return
        }
        try {
            view.loadUrl(SITE_URL)
        } catch (e: Exception) {
            originGiveUp()
            return
        }
        main.removeCallbacks(originTimeout)
        main.postDelayed(originTimeout, ORIGIN_PAGE_TIMEOUT_MS)
    }

    /**
     * Has the bridge a real page? The probe is the answer: a fetch from the
     * site's own document, with the site's cookies, that the site answers 200.
     * A wall or no answer gets three tries (the challenge's own JavaScript may
     * still be running), then one reload of the bridge, then the bridge is
     * declared dead and every fetch goes the native way.
     */
    private fun probeOrigin() {
        if (originReady || originFailed || challengePending.isNotEmpty()) return
        val marks = jsArray(CHALLENGE_MARKS.toList())
        val script = "(function(){try{fetch(" + jsString(SITE_URL) + "," +
            "{credentials:'include',cache:'no-store',headers:{" +
            "'Accept':'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'," +
            "'Accept-Language':'ar,en;q=0.8'}})" +
            ".then(function(r){return r.text().then(function(b){" +
            "var h=b||'';var grid=h.indexOf('/titles/')!==-1||h.indexOf('/episode/')!==-1;" +
            "var marks=" + marks + ";var wall=false;" +
            "for(var i=0;i<marks.length;i++){if(h.indexOf(marks[i])!==-1){wall=true;break;}}" +
            "A3Origin.onProbe(r.status,grid&&!wall);" +
            "})}).catch(function(e){A3Origin.onProbe(0,false)});" +
            "}catch(e){A3Origin.onProbe(-1,false)}})()"
        try {
            origin?.evaluateJavascript(script, null)
        } catch (e: Exception) {
            originGiveUp()
        }
    }

    private fun originProbeAnswer(status: Int, real: Boolean) {
        if (originReady || originFailed || challengePending.isNotEmpty()) return
        if (status in 200..299 && real) {
            originReady = true
            originFailed = false
            lastChallenge = false
            lastRealPageAt = System.currentTimeMillis()
            main.removeCallbacks(originTimeout)
            pushOriginState("ready")
            return
        }
        originProbeTries += 1
        if (originProbeTries <= 3) {
            main.postDelayed({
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
            main.postDelayed({
                try {
                    val view = origin
                    if (view == null) rebuildOrigin() else view.reload()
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
        listener?.onState(state)
    }

    /** Short strings as one JSON array literal, for a JS argument. */
    private fun jsArray(items: List<String>): String {
        val out = JSONArray()
        for (item in items) out.put(item)
        return out.toString()
    }

    /** The site's own host only: any other host would be answered by CORS. */
    private fun allowed(url: String): Boolean {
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
            origin?.evaluateJavascript(script, null)
        } catch (e: Exception) {
            listener?.onFetch(id, 0, "")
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
        main.removeCallbacks(originNavTimeout)
        main.postDelayed(originNavTimeout, ORIGIN_NAV_TIMEOUT_MS)
        try {
            val view = origin
            if (view == null) throw IllegalStateException("no bridge")
            view.loadUrl(url)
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
            origin?.evaluateJavascript(script, null)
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
        main.removeCallbacks(originNavTimeout)
        var text = body
        if (text.length > MAX_PAGE_CHARS) text = text.substring(0, MAX_PAGE_CHARS)
        listener?.onNav(id, status, text, stages)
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
        main.postDelayed({
            try {
                val view = origin
                if (view == null) rebuildOrigin() else view.loadUrl(SITE_URL)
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
            origin?.evaluateJavascript(script, null)
        } catch (e: Exception) {
            listener?.onFetch(id, 0, "")
        }
    }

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

    companion object {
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

        /* The site serves a challenge to obvious app traffic; it answers this
         * desktop Chrome user agent the way it answers a browser. */
        private const val UA_DESKTOP =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

        private const val PAGE_TIMEOUT_MS = 15000
        private const val MAX_PAGE_CHARS = 700000
        private const val PROXY_ANSWER_TIMEOUT_MS = 46000L
        /* how long a real page keeps /a3/health answering "ready" */
        private const val BRIDGE_FRESH_MS = 300000L
        /* how long the reloaded home gets to clear the challenge */
        private const val CHALLENGE_WAIT_MS = 12000L
        private const val CHALLENGE_POLL_MS = 600L

        /* What a challenge page says. A body that carries the site's results
         * grid is a real page even if a script mentions one of these. */
        private val CHALLENGE_MARKS = arrayOf(
            "Just a moment", "cf-challenge", "challenge-platform", "cf_chl",
            "cf-browser-verification", "__cf_chl", "Attention Required",
            "Checking your browser", "الموقع حجب الطلب", "حجب الطلب"
        )

        /** A body with no results grid that carries challenge markers. */
        fun looksLikeChallenge(body: String): Boolean {
            if (body.isBlank()) return false
            if (body.contains("/titles/") || body.contains("/episode/")) return false
            for (m in CHALLENGE_MARKS) {
                if (body.contains(m)) return true
            }
            return false
        }

        /** One cookie jar for every page this app fetches. */
        val cookieJar = CookieManager(null, CookiePolicy.ACCEPT_ALL)
    }
}
