package com.anime3rb.tv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper

/**
 * The foreground service that owns the TV's page proxy on port 8081 and the
 * hidden bridge WebView behind it.
 *
 * The socket used to live in MainActivity, so closing the activity or letting
 * the screen go dark left the TV with nothing to read. Now the service holds
 * the ServerSocket and the origin bridge [OriginEngine], and stays in front
 * with a low-importance notification: the activity only starts the service
 * and reads its status, so the bridge answers the TV whether or not the
 * activity is still there. Swiping the task keeps the service
 * (stopWithTask="false"); only stopping the service closes the socket.
 */
class ProxyService : Service() {

    private var proxy: PageProxy? = null
    private var engine: OriginEngine? = null
    private val main = Handler(Looper.getMainLooper())

    private val host = object : PageProxy.Host {
        override fun ready(): Boolean = engine?.isReady() ?: false

        override fun state(): String = engine?.bridgeState() ?: "failed"

        override fun page(id: String, url: String, callback: (Int, String) -> Unit) {
            val e = engine
            if (e == null) {
                callback(0, "")
            } else {
                e.requestPage(id, url, callback)
            }
        }

        override fun headers(url: String): Map<String, String> =
            engine?.mediaHeaders(url) ?: emptyMap()

        override fun note(line: String) {
            engine?.note(line)
        }
    }

    override fun onCreate() {
        super.onCreate()
        running = true
        createChannel()
        startInForeground()

        val e = OriginEngine(this)
        e.listener = activeListener
        engine = e
        activeEngine = e
        main.post { e.start() }

        val p = PageProxy(PORT, host)
        proxy = p
        p.start()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        try {
            proxy?.stop()
        } catch (e: Exception) {
            // the socket is already gone
        }
        proxy = null
        engine?.destroy()
        engine = null
        activeEngine = null
        running = false
        super.onDestroy()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "وسيط anime3rb",
            NotificationManager.IMPORTANCE_LOW
        )
        channel.description = "الوسيط خدام — التلفاز كايقرا من التيليفون"
        channel.setShowBadge(false)
        manager.createNotificationChannel(channel)
    }

    @Suppress("DEPRECATION")
    private fun buildNotification(): Notification {
        val open = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(
            this,
            0,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            Notification.Builder(this)
        }
        return builder
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("وسيط anime3rb")
            .setContentText("الوسيط خدام — التلفاز كايقرا من التيليفون")
            .setContentIntent(pending)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .build()
    }

    private fun startInForeground() {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    companion object {
        const val PORT = 8081
        private const val CHANNEL_ID = "anime3rb_proxy"
        private const val NOTIFICATION_ID = 8081

        /** true from onCreate to onDestroy, read by the diagnostics line. */
        @Volatile
        var running: Boolean = false
            private set

        /** The service's origin bridge, shared with the activity's page. */
        @Volatile
        private var activeEngine: OriginEngine? = null

        /** The activity's page listener, kept across a service restart. */
        @Volatile
        private var activeListener: OriginEngine.Listener? = null

        fun bridge(): OriginEngine? = activeEngine

        /** ready | loading | challenge | failed, as the bridge really stands. */
        fun bridgeState(): String = activeEngine?.bridgeState() ?: "failed"

        /** The activity's visible page listens here while it is alive. */
        fun attachPage(listener: OriginEngine.Listener) {
            activeListener = listener
            activeEngine?.listener = listener
        }

        fun detachPage(listener: OriginEngine.Listener) {
            if (activeListener === listener) activeListener = null
            val e = activeEngine
            if (e != null && e.listener === listener) e.listener = null
        }

        fun start(context: Context) {
            val intent = Intent(context, ProxyService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, ProxyService::class.java))
        }
    }
}
