package com.anime3rb.tv

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.net.URLDecoder
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The phone as a small page proxy for the TV.
 *
 * The TV's own engine (Tizen 5.5 WebKit) cannot answer the challenge
 * anime3rb.com serves to app traffic, so every page the TV asks for is
 * blocked; the phone's hidden WebView can answer it. This listens on port 8081
 * on the LAN and answers three routes:
 *
 *   GET /a3?u=<percent-encoded absolute URL>   the page HTML, fetched through
 *                                              the bridge inside the site
 *   GET /a3/health                             {"ok":true,"bridge":"ready|loading|challenge|failed"}
 *   GET /a3/media?u=<...>                      the bytes of a media URL, so a
 *                                              TV player that refuses the
 *                                              signed URL can play it anyway
 *
 * Everything else is 404. The page route answers 503 {"ready":false} while the
 * bridge is not up, and 503 {"challenge":true} when the site's challenge came
 * back again after the bridge reloaded and retried once, so the TV knows to
 * show the waiting message and try again instead of rendering an empty page.
 * Each answer carries Access-Control-Allow-Origin: * because the TV reads them
 * as XHR from its own file:// widget.
 *
 * It is deliberately small: one ServerSocket, four worker threads, no state
 * beyond the request in flight, and every media byte streamed straight
 * through with the Range header passed on.
 */
class PageProxy(private val port: Int, private val host: Host) {

    /** What the shell gives the proxy: its bridge, its headers, its log. */
    interface Host {
        /** the bridge can answer a page right now */
        fun ready(): Boolean

        /** the bridge's own state: ready | loading | challenge | failed */
        fun state(): String

        /** one page, through the bridge or the shell's client; answers once */
        fun page(id: String, url: String, callback: (Int, String) -> Unit)

        /** the headers a media request carries: UA, Referer, cookies */
        fun headers(url: String): Map<String, String>

        /** one line for the debug line under the video */
        fun note(line: String)
    }

    private val workers = Executors.newFixedThreadPool(4)
    private val seq = AtomicInteger(0)
    @Volatile private var server: ServerSocket? = null

    fun start() {
        if (server != null) return
        Thread({
            var socket: ServerSocket? = null
            try {
                socket = ServerSocket()
                socket.reuseAddress = true
                socket.bind(InetSocketAddress(port))
                server = socket
                host.note("proxy $port · ready")
                while (!socket.isClosed) {
                    val client = try {
                        socket.accept()
                    } catch (e: IOException) {
                        break
                    }
                    workers.execute { serve(client) }
                }
            } catch (e: Exception) {
                /* the port is taken (a second copy of the app) or the phone
                 * refused it: say so once and stay quiet */
                host.note("proxy $port · no port")
                try {
                    socket?.close()
                } catch (ignored: IOException) {
                    // nothing to close
                }
            }
        }, "a3-proxy").start()
    }

    fun stop() {
        val socket = server
        server = null
        try {
            socket?.close()
        } catch (e: IOException) {
            // already gone
        }
        workers.shutdownNow()
    }

    /* ---------- one client ---------- */

    private fun serve(client: Socket) {
        try {
            client.soTimeout = SOCKET_TIMEOUT_MS
            val head = readHead(client.getInputStream())
            if (head.isEmpty()) return
            val out = client.getOutputStream()

            val lines = head.split("\r\n")
            if (lines.isEmpty()) return
            val first = lines[0].split(" ")
            if (first.size < 2) return
            val method = first[0].uppercase(Locale.ROOT)
            val target = first[1]
            val headers = HashMap<String, String>()
            for (i in 1 until lines.size) {
                val line = lines[i]
                val colon = line.indexOf(':')
                if (colon > 0) {
                    headers[line.substring(0, colon).trim().lowercase(Locale.ROOT)] =
                        line.substring(colon + 1).trim()
                }
            }

            val mark = target.indexOf('?')
            val path = if (mark >= 0) target.substring(0, mark) else target
            val query = if (mark >= 0) target.substring(mark + 1) else ""
            val url = param(query, "u")

            when {
                method == "OPTIONS" -> writeHead(out, 204, emptyMap())
                path == "/a3/health" -> writeJson(
                    out, 200,
                    "{\"ok\":true,\"bridge\":\"" + host.state().replace("\"", "") + "\"}"
                )
                path == "/a3" || path == "/a3/" -> {
                    if (url.isNullOrBlank()) writeJson(out, 400, "{\"error\":\"no url\"}")
                    else page(url, out)
                }
                path == "/a3/media" -> {
                    if (url.isNullOrBlank()) writeJson(out, 400, "{\"error\":\"no url\"}")
                    else media(url, headers["range"], method == "HEAD", out)
                }
                else -> writeJson(out, 404, "{\"error\":\"not here\"}")
            }
        } catch (e: Exception) {
            /* the TV hung up, or the request was junk: nothing to answer */
        } finally {
            try {
                client.close()
            } catch (e: IOException) {
                // already closed
            }
        }
    }

    /* ---------- /a3 ---------- */

    private fun page(url: String, out: OutputStream) {
        if (!host.ready()) {
            writeJson(out, 503, "{\"ready\":false}")
            return
        }
        host.note("proxy $port · busy")
        val id = "px" + seq.incrementAndGet()
        val answer = Answer()
        host.page(id, url) { status, body -> answer.set(status, body) }
        val done = answer.await(PAGE_TIMEOUT_MS)
        val status = if (done) answer.status else 0
        val body = if (done) answer.body else ""
        when {
            status == 503 && body.contains("\"challenge\"") ->
                writeJson(out, 503, "{\"challenge\":true}")
            status == 503 && body.contains("\"ready\"") ->
                writeJson(out, 503, "{\"ready\":false}")
            status in 200..299 && body.isNotEmpty() -> writeHtml(out, 200, body)
            status == 0 -> writeJson(out, 504, "{\"ready\":true,\"error\":\"timeout\"}")
            else -> writeHtml(out, status, body)
        }
        host.note("proxy $port · ready")
    }

    /* ---------- /a3/media ---------- */

    private fun media(url: String, range: String?, head: Boolean, out: OutputStream) {
        var conn: HttpURLConnection? = null
        var answered = false
        try {
            val c = URL(url).openConnection() as HttpURLConnection
            conn = c
            c.requestMethod = if (head) "HEAD" else "GET"
            c.instanceFollowRedirects = true
            c.connectTimeout = CONNECT_TIMEOUT_MS
            c.readTimeout = READ_TIMEOUT_MS
            for ((name, value) in host.headers(url)) c.setRequestProperty(name, value)
            if (!range.isNullOrBlank()) c.setRequestProperty("Range", range)
            c.connect()

            val status = c.responseCode
            val reply = HashMap<String, String>()
            reply["Content-Type"] = c.contentType ?: "application/octet-stream"
            reply["Accept-Ranges"] = c.getHeaderField("Accept-Ranges") ?: "bytes"
            reply["Cache-Control"] = "no-store"
            val length = c.getHeaderField("Content-Length")
            if (!length.isNullOrBlank()) reply["Content-Length"] = length
            writeHead(out, status, reply)
            answered = true
            if (head) return
            val stream = if (status in 200..299) c.inputStream else c.errorStream
            copy(stream, out)
        } catch (e: Exception) {
            /* A stream that broke halfway has already carried its head: no
             * second answer is possible, the socket just closes. */
            if (!answered) {
                try {
                    writeJson(out, 502, "{\"error\":\"media\"}")
                } catch (ignored: Exception) {
                    // the client is gone
                }
            }
        } finally {
            try {
                conn?.disconnect()
            } catch (ignored: Exception) {
                // nothing open
            }
        }
    }

    /* ---------- bytes ---------- */

    /** The request line and headers, read to the blank line, never past it. */
    private fun readHead(input: InputStream): String {
        val buffer = ByteArrayOutputStream()
        var tail = 0
        while (buffer.size() < MAX_HEAD_BYTES) {
            val b = input.read()
            if (b < 0) break
            buffer.write(b)
            tail = (tail shl 8) or b
            if (tail == 0x0d0a0d0a) break
        }
        return String(buffer.toByteArray(), Charsets.ISO_8859_1)
    }

    private fun copy(input: InputStream?, out: OutputStream) {
        if (input == null) return
        val buffer = ByteArray(COPY_BUFFER)
        try {
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                out.write(buffer, 0, n)
                out.flush()
            }
        } catch (e: Exception) {
            /* the player stopped reading, or the host closed the stream */
        } finally {
            try {
                input.close()
            } catch (ignored: Exception) {
                // already closed
            }
        }
    }

    private fun writeHead(out: OutputStream, status: Int, headers: Map<String, String>) {
        val text = StringBuilder()
        text.append("HTTP/1.1 ").append(status).append(' ').append(reason(status)).append("\r\n")
        for ((name, value) in headers) {
            text.append(name).append(": ").append(value).append("\r\n")
        }
        if (!headers.containsKey("Access-Control-Allow-Origin")) {
            text.append("Access-Control-Allow-Origin: *\r\n")
        }
        text.append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
        text.append("Access-Control-Allow-Headers: *\r\n")
        text.append("Connection: close\r\n\r\n")
        out.write(text.toString().toByteArray(Charsets.UTF_8))
        out.flush()
    }

    private fun writeJson(out: OutputStream, status: Int, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        writeHead(
            out, status,
            linkedMapOf(
                "Content-Type" to "application/json; charset=utf-8",
                "Content-Length" to bytes.size.toString()
            )
        )
        out.write(bytes)
        out.flush()
    }

    private fun writeHtml(out: OutputStream, status: Int, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        writeHead(
            out, status,
            linkedMapOf(
                "Content-Type" to "text/html; charset=utf-8",
                "Content-Length" to bytes.size.toString()
            )
        )
        out.write(bytes)
        out.flush()
    }

    private fun reason(status: Int): String = when (status) {
        200 -> "OK"
        204 -> "No Content"
        206 -> "Partial Content"
        400 -> "Bad Request"
        403 -> "Forbidden"
        404 -> "Not Found"
        429 -> "Too Many Requests"
        502 -> "Bad Gateway"
        503 -> "Service Unavailable"
        504 -> "Gateway Timeout"
        else -> "OK"
    }

    /** One query parameter, percent-decoded; null when it is not there. */
    private fun param(query: String, name: String): String? {
        if (query.isEmpty()) return null
        for (part in query.split("&")) {
            val eq = part.indexOf('=')
            val key = if (eq >= 0) part.substring(0, eq) else part
            if (key != name) continue
            val value = if (eq >= 0) part.substring(eq + 1) else ""
            return try {
                URLDecoder.decode(value, "UTF-8")
            } catch (e: Exception) {
                null
            }
        }
        return null
    }

    /** The answer the bridge owes a request, awaited by the serving thread. */
    private class Answer {
        @Volatile var status = 0
        @Volatile var body = ""
        private val latch = CountDownLatch(1)

        fun set(status: Int, body: String) {
            this.status = status
            this.body = body
            latch.countDown()
        }

        fun await(ms: Long): Boolean = try {
            latch.await(ms, TimeUnit.MILLISECONDS)
        } catch (e: InterruptedException) {
            false
        }
    }

    companion object {
        private const val SOCKET_TIMEOUT_MS = 20000
        private const val CONNECT_TIMEOUT_MS = 15000
        private const val READ_TIMEOUT_MS = 20000
        private const val PAGE_TIMEOUT_MS = 42000L
        private const val MAX_HEAD_BYTES = 16384
        private const val COPY_BUFFER = 32 * 1024
    }
}
