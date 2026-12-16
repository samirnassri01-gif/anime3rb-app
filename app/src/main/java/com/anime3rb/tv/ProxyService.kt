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
import android.os.IBinder

/**
 * The foreground service that owns the TV's page proxy on port 8081.
 *
 * The socket used to live in MainActivity, so closing the activity or letting
 * the screen go dark left the TV with nothing to read. Now the service holds
 * the ServerSocket and stays in front with a low-importance notification; the
 * running activity supplies the bridge [PageProxy.Host] that answers the pages
 * and the process keeps running in the background. Swiping the task keeps the
 * service (stopWithTask="false"); only stopping the service closes the socket.
 */
class ProxyService : Service() {

    private var proxy: PageProxy? = null

    private val host = object : PageProxy.Host {
        override fun ready(): Boolean = activeHost?.ready() ?: false

        override fun page(id: String, url: String, callback: (Int, String) -> Unit) {
            val h = activeHost
            if (h == null) {
                callback(0, "")
            } else {
                h.page(id, url, callback)
            }
        }

        override fun headers(url: String): Map<String, String> =
            activeHost?.headers(url) ?: emptyMap()

        override fun note(line: String) {
            activeHost?.note(line)
        }
    }

    override fun onCreate() {
        super.onCreate()
        running = true
        createChannel()
        startInForeground()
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

        /** The bridge of the live activity, or null while it is gone. */
        @Volatile
        private var activeHost: PageProxy.Host? = null

        fun attach(host: PageProxy.Host) {
            activeHost = host
        }

        fun detach(host: PageProxy.Host) {
            if (activeHost === host) activeHost = null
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
