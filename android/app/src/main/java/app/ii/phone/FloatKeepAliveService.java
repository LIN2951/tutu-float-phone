package app.ii.phone;

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.*;

/** Opt-in: keeps the app process and its timers running so characters can message while in the background. */
public class FloatKeepAliveService extends Service {
    private static final String CHANNEL="float-keep-alive";
    private PowerManager.WakeLock lock;

    @SuppressWarnings("deprecation")
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (Build.VERSION.SDK_INT>=26)
            getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CHANNEL, "后台保活", NotificationManager.IMPORTANCE_MIN));
        Intent open=new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        Notification.Builder builder=Build.VERSION.SDK_INT>=26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification notification=builder.setSmallIcon(R.drawable.ic_media_note)
            .setContentTitle("float 正在后台运行").setContentText("用于接收角色消息，可在设置 → 关于与更新中关闭")
            .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE)).setOngoing(true).build();
        if (Build.VERSION.SDK_INT>=34) startForeground(4102, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(4102, notification);
        if (lock==null) {
            lock=((PowerManager)getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "float:keep-alive");
            lock.setReferenceCounted(false);
            lock.acquire();
        }
        return START_NOT_STICKY;
    }
    @Override public void onTaskRemoved(Intent rootIntent) { stopSelf(); }
    @Override public void onDestroy() { if (lock!=null && lock.isHeld()) lock.release(); super.onDestroy(); }
    @Override public IBinder onBind(Intent intent) { return null; }
}
