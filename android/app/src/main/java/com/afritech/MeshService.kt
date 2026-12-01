package com.afritech

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder

/**
 * MeshService — Android ForegroundService keeping the offline mesh alive when
 * the screen locks or the user switches apps.
 *
 * Owns nothing itself: it ensures the process-wide [MeshController] transport
 * is running and posts a LOW-importance "AfriChat Offline Mesh Active"
 * notification so Android won't kill the process and no message is silently
 * dropped. BLE / Wi-Fi Direct discovery + incoming frames keep flowing.
 *
 * Honest scope: keeps the PROCESS + transport alive; it does NOT prove
 * delivery (no multi-hop, no guaranteed delivery) and two-device operation
 * still needs verification.
 */
class MeshService : Service() {

    override fun onCreate() {
        super.onCreate()
        createChannel()
        MeshController.init(this)
        MeshController.ensureStarted()
        startForeground(NOTIF_ID, buildNotification("AfriChat Offline Mesh Active", "Waiting for peers…"))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        MeshController.init(this)
        MeshController.ensureStarted()
        return START_STICKY // restart if the system kills us
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "AfriChat mesh",
                NotificationManager.IMPORTANCE_LOW // no sound, no badge
            ).apply {
                description = "Shown while the offline mesh transport is running"
                setShowBadge(false)
            }
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .createNotificationChannel(channel)
        }
    }

    private fun buildNotification(title: String, text: String): Notification {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "afri_mesh"
        private const val NOTIF_ID = 4711

        fun start(context: Context) {
            val intent = Intent(context, MeshService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (e: Exception) {
                // e.g. background-start restriction; mesh still runs in-process
            }
        }

        fun stop(context: Context) {
            try { context.stopService(Intent(context, MeshService::class.java)) } catch (e: Exception) { }
        }
    }
}
