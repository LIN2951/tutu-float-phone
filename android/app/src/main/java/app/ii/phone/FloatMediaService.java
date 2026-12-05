package app.ii.phone;

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.*;
import android.util.Base64;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Notification-shade media card. The WebView stays the only audio player; this mirrors and controls it. */
public class FloatMediaService extends Service {
    static final String UPDATE="app.ii.phone.media.UPDATE", CONTROL="app.ii.phone.media.CONTROL";
    private static final String CHANNEL="float-media";
    private static final int ID=4101;
    static volatile boolean running=false;

    private final Handler main=new Handler(Looper.getMainLooper());
    private MediaSession session;
    private String title="", artist="", coverUrl="";
    private double duration, position;
    private boolean playing, liked;
    private Bitmap cover;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    /** While playing, the CPU and Wi-Fi must stay up so the next song can be fetched with the screen off. */
    private void holdAwake(boolean hold) {
        if (hold) {
            if (!wakeLock.isHeld()) wakeLock.acquire(60*60*1000L);
            if (!wifiLock.isHeld()) wifiLock.acquire();
        } else {
            // Pause also happens briefly between songs, so let go a little later.
            if (wakeLock.isHeld()) wakeLock.acquire(60*1000L);
            if (wifiLock.isHeld()) wifiLock.release();
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        running=true;
        if (Build.VERSION.SDK_INT>=26) {
            NotificationChannel channel=new NotificationChannel(CHANNEL, "音乐播放", NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
        session=new MediaSession(this, "float-music");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { control("play", 0); }
            @Override public void onPause() { control("pause", 0); }
            @Override public void onSkipToNext() { control("next", 0); }
            @Override public void onSkipToPrevious() { control("prev", 0); }
            @Override public void onStop() { control("close", 0); }
            @Override public void onSeekTo(long millis) { control("seek", millis/1000d); }
            @Override public void onCustomAction(String action, Bundle extras) { control(action, 0); }
        });
        session.setActive(true);
        wakeLock=((PowerManager)getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "float:music");
        wakeLock.setReferenceCounted(false);
        wifiLock=((WifiManager)getApplicationContext().getSystemService(WIFI_SERVICE)).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "float:music");
        wifiLock.setReferenceCounted(false);
    }

    private void control(String action, double at) {
        FloatSystemPlugin.emit(action, at);
        if (action.equals("close")) stopSelf();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent!=null && CONTROL.equals(intent.getAction())) {
            control(intent.getStringExtra("action"), 0);
            return START_NOT_STICKY;
        }
        if (intent!=null && UPDATE.equals(intent.getAction())) {
            title=intent.getStringExtra("title"); artist=intent.getStringExtra("artist");
            duration=intent.getDoubleExtra("duration", 0); position=intent.getDoubleExtra("position", 0);
            playing=intent.getBooleanExtra("playing", false); liked=intent.getBooleanExtra("liked", false);
            String next=FloatSystemPlugin.coverUrl;
            if (next!=null && !next.equals(coverUrl)) { coverUrl=next; cover=null; loadCover(next); }
        }
        publish();
        holdAwake(playing);
        return START_NOT_STICKY;
    }

    private void loadCover(final String source) {
        if (source.isEmpty()) return;
        new Thread(() -> {
            Bitmap bitmap=null;
            try {
                if (source.startsWith("data:")) {
                    byte[] bytes=Base64.decode(source.substring(source.indexOf(',')+1), Base64.DEFAULT);
                    bitmap=BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                } else if (source.startsWith("http")) {
                    HttpURLConnection connection=(HttpURLConnection)new URL(source.replaceFirst("^http:", "https:")).openConnection();
                    connection.setConnectTimeout(10000); connection.setReadTimeout(10000);
                    try (InputStream in=connection.getInputStream()) { bitmap=BitmapFactory.decodeStream(in); }
                    finally { connection.disconnect(); }
                }
                if (bitmap!=null && Math.max(bitmap.getWidth(), bitmap.getHeight())>512) {
                    float scale=512f/Math.max(bitmap.getWidth(), bitmap.getHeight());
                    bitmap=Bitmap.createScaledBitmap(bitmap, Math.round(bitmap.getWidth()*scale), Math.round(bitmap.getHeight()*scale), true);
                }
            } catch (Exception | OutOfMemoryError error) { android.util.Log.w("FloatMedia", "cover", error); }
            final Bitmap result=bitmap;
            main.post(() -> { if (running && source.equals(coverUrl) && result!=null) { cover=result; publish(); } });
        }).start();
    }

    private PendingIntent button(String action, int request) {
        Intent intent=new Intent(this, FloatMediaService.class).setAction(CONTROL).putExtra("action", action);
        return PendingIntent.getService(this, request, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @SuppressWarnings("deprecation")
    private Notification.Action action(int icon, String label, String name, int request) {
        return new Notification.Action.Builder(icon, label, button(name, request)).build();
    }

    @SuppressWarnings("deprecation")
    private void publish() {
        MediaMetadata.Builder metadata=new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, (long)(duration*1000));
        if (cover!=null) metadata.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover);
        session.setMetadata(metadata.build());

        int likeIcon=liked ? R.drawable.ic_media_liked : R.drawable.ic_media_like;
        String likeLabel=liked ? "取消喜欢" : "喜欢";
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO | PlaybackState.ACTION_STOP)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, (long)(position*1000), playing ? 1f : 0f)
            // Android 13+ draws its buttons from the playback state, not the notification actions.
            .addCustomAction(new PlaybackState.CustomAction.Builder("like", likeLabel, likeIcon).build())
            .addCustomAction(new PlaybackState.CustomAction.Builder("close", "关闭", R.drawable.ic_media_close).build())
            .build());

        Intent open=new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        Notification.Builder builder=Build.VERSION.SDK_INT>=26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        builder.setSmallIcon(R.drawable.ic_media_note)
            .setContentTitle(title).setContentText(artist).setLargeIcon(cover)
            .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
            .setVisibility(Notification.VISIBILITY_PUBLIC).setOngoing(playing).setShowWhen(false).setOnlyAlertOnce(true)
            .addAction(action(likeIcon, likeLabel, "like", 1))
            .addAction(action(android.R.drawable.ic_media_previous, "上一首", "prev", 2))
            .addAction(playing ? action(android.R.drawable.ic_media_pause, "暂停", "pause", 3) : action(android.R.drawable.ic_media_play, "播放", "play", 4))
            .addAction(action(android.R.drawable.ic_media_next, "下一首", "next", 5))
            .addAction(action(R.drawable.ic_media_close, "关闭", "close", 6))
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(1, 2, 3));
        Notification notification=builder.build();
        if (Build.VERSION.SDK_INT>=29) startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(ID, notification);
    }

    @Override public void onTaskRemoved(Intent rootIntent) { stopSelf(); }
    @Override public void onDestroy() {
        running=false;
        if (wakeLock.isHeld()) wakeLock.release();
        if (wifiLock.isHeld()) wifiLock.release();
        session.setActive(false);
        session.release();
        stopForeground(true);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
