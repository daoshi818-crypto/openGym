package ch.duartesantos.opengym;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** Keeps the existing vivo SDK registration alive while a phone-led workout is shared. */
public final class WatchWorkoutService extends Service {
    private static final String CHANNEL = "watch-workout-sync";
    static void enable(Context context, boolean enable) {
        Intent intent = new Intent(context, WatchWorkoutService.class);
        if (!enable) context.stopService(intent);
        else if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
        else context.startService(intent);
    }
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String title = intent == null ? null : intent.getStringExtra("title");
        String subtitle = intent == null ? null : intent.getStringExtra("subtitle");
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "openGym 训练同步", NotificationManager.IMPORTANCE_LOW));
            builder = new Notification.Builder(this, CHANNEL);
        } else builder = new Notification.Builder(this);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification notification = builder.setSmallIcon(R.drawable.ic_stat_dumbbell)
                .setContentTitle(title == null || title.trim().isEmpty() ? "openGym 训练同步中" : title)
                .setContentText(subtitle == null || subtitle.trim().isEmpty() ? "正在同步手机与手表的训练进度" : subtitle)
                .setOnlyAlertOnce(true).setOngoing(true).setContentIntent(open).build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(43, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(43, notification);
        return START_NOT_STICKY;
    }
}
