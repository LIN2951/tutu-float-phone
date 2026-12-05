package app.ii.phone;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** "标为已读" on a message notification: dismisses that chat's notifications without opening the app. */
public class FloatNotificationReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String sessionId=intent.getStringExtra(FloatNotifications.EXTRA_SESSION);
        if (sessionId!=null && !sessionId.isEmpty()) FloatNotifications.clear(context, sessionId);
    }
}
