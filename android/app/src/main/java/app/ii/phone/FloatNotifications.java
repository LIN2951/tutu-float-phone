package app.ii.phone;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.*;
import android.net.Uri;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import android.util.Base64;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.graphics.drawable.IconCompat;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicInteger;

/** One heads-up notification per chat message: sender, text and round avatar. Tagged by chat so a chat can be cleared. */
final class FloatNotifications {
    private static final String CHANNEL="chat-messages-popup";
    static final String EXTRA_SESSION="floatChatSessionId";
    private static final AtomicInteger NEXT=new AtomicInteger((int)(System.currentTimeMillis()%1000000)+10000);
    private FloatNotifications() {}

    private static void createChannel(Context context) {
        if (Build.VERSION.SDK_INT<26) return;
        NotificationChannel channel=new NotificationChannel(CHANNEL, "角色消息", NotificationManager.IMPORTANCE_HIGH);
        channel.setShowBadge(true);
        channel.enableVibration(true);
        context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    static void show(Context context, String sessionId, String title, String body, String avatar) {
        createChannel(context);
        // One notification per chat: new messages pile up inside it like a chat thread, instead of a stack of rows.
        int id=(sessionId==null?"":sessionId).hashCode();
        // The data URI keeps each chat's PendingIntent distinct.
        Intent open=new Intent(context, MainActivity.class).setData(Uri.parse("float://chat/"+Uri.encode(sessionId)))
            .putExtra(EXTRA_SESSION, sessionId).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags=PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Bitmap icon=roundAvatar(avatar);
        Person.Builder personBuilder=new Person.Builder().setName(title==null||title.isEmpty()?"消息":title);
        if (icon!=null) personBuilder.setIcon(IconCompat.createWithBitmap(icon));
        Person sender=personBuilder.build();
        // The reader ("me") must be a different person from the sender, or the system draws the
        // character's own lines as messages I sent.
        Person me=new Person.Builder().setName("我").build();
        long now=System.currentTimeMillis();
        NotificationCompat.MessagingStyle style=null;
        if (Build.VERSION.SDK_INT>=23) {
            try {
                for (StatusBarNotification item : context.getSystemService(NotificationManager.class).getActiveNotifications()) {
                    if (item.getId()==id && sessionId.equals(item.getTag())) {
                        style=NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(item.getNotification());
                        break;
                    }
                }
            } catch (Exception ignored) {}
        }
        boolean existing=style!=null;
        if (style==null) style=new NotificationCompat.MessagingStyle(me);
        style.addMessage(body, now, sender);
        // Keep the thread short: the latest messages are what matters.
        java.util.List<NotificationCompat.MessagingStyle.Message> history=style.getMessages();
        if (history.size()>6) {
            NotificationCompat.MessagingStyle trimmed=new NotificationCompat.MessagingStyle(me);
            for (NotificationCompat.MessagingStyle.Message m : history.subList(history.size()-6, history.size())) trimmed.addMessage(m);
            style=trimmed;
        }
        NotificationCompat.Builder builder=new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_message)
            .setColor(0xFF3A3A3F)
            .setStyle(style)
            .setContentTitle(title).setContentText(body)
            .setContentIntent(PendingIntent.getActivity(context, 0, open, flags))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(Notification.DEFAULT_ALL)
            .setOnlyAlertOnce(existing)
            .setWhen(now).setShowWhen(true)
            .setAutoCancel(true);
        if (icon!=null) builder.setLargeIcon(icon);
        try { NotificationManagerCompat.from(context).notify(sessionId, id, builder.build()); }
        catch (SecurityException denied) { android.util.Log.w("FloatNotifications", "permission", denied); }
    }

    /** Removes one chat's notifications, or every chat notification when sessionId is empty. */
    static void clear(Context context, String sessionId) {
        if (Build.VERSION.SDK_INT<23) return;
        NotificationManager manager=context.getSystemService(NotificationManager.class);
        for (StatusBarNotification item : manager.getActiveNotifications()) {
            String tag=item.getTag();
            if (tag==null) continue;
            boolean match=sessionId==null || sessionId.isEmpty()
                ? Build.VERSION.SDK_INT>=26 && CHANNEL.equals(item.getNotification().getChannelId())
                : tag.equals(sessionId);
            if (match) manager.cancel(tag, item.getId());
        }
    }

    private static Bitmap roundAvatar(String source) {
        if (source==null || source.isEmpty()) return null;
        try {
            Bitmap bitmap=null;
            if (source.startsWith("data:")) {
                byte[] bytes=Base64.decode(source.substring(source.indexOf(',')+1), Base64.DEFAULT);
                bitmap=BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            } else if (source.startsWith("http")) {
                HttpURLConnection connection=(HttpURLConnection)new URL(source.replaceFirst("^http:", "https:")).openConnection();
                connection.setConnectTimeout(5000); connection.setReadTimeout(5000);
                try (InputStream in=connection.getInputStream()) { bitmap=BitmapFactory.decodeStream(in); }
                finally { connection.disconnect(); }
            }
            if (bitmap==null) return null;
            int side=Math.min(bitmap.getWidth(), bitmap.getHeight()), size=Math.min(side, 192);
            Bitmap result=Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas=new Canvas(result);
            Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
            canvas.drawCircle(size/2f, size/2f, size/2f, paint);
            paint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.SRC_IN));
            int left=(bitmap.getWidth()-side)/2, top=(bitmap.getHeight()-side)/2;
            canvas.drawBitmap(bitmap, new Rect(left, top, left+side, top+side), new Rect(0, 0, size, size), paint);
            return result;
        } catch (Exception | OutOfMemoryError error) {
            android.util.Log.w("FloatNotifications", "avatar", error);
            return null;
        }
    }
}
