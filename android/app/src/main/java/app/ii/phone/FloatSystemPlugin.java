package app.ii.phone;

import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;

/** Bridge between the web player and the Android media card / background keep-alive. */
@CapacitorPlugin(name="FloatSystem")
public class FloatSystemPlugin extends Plugin {
    private static FloatSystemPlugin instance;
    @Override public void load() { instance=this; }

    static void emit(String action, double position) {
        FloatSystemPlugin plugin=instance;
        if (plugin!=null) plugin.notifyListeners("mediaControl", new JSObject().put("action", action).put("position", position));
    }

    @PluginMethod public void updateMedia(PluginCall call) {
        Intent intent=new Intent(getContext(), FloatMediaService.class).setAction(FloatMediaService.UPDATE)
            .putExtra("title", call.getString("title", ""))
            .putExtra("artist", call.getString("artist", ""))
            .putExtra("coverUrl", call.getString("coverUrl", ""))
            .putExtra("duration", call.getData().optDouble("duration", 0))
            .putExtra("position", call.getData().optDouble("position", 0))
            .putExtra("playing", call.getBoolean("playing", false))
            .putExtra("liked", call.getBoolean("liked", false));
        // A foreground service can only be created while playing; later updates go to the running one.
        if (!FloatMediaService.running && !call.getBoolean("playing", false)) { call.resolve(); return; }
        try {
            if (FloatMediaService.running) getContext().startService(intent);
            else ContextCompat.startForegroundService(getContext(), intent);
            call.resolve();
        } catch (Exception error) { call.reject("无法显示播放卡片：" + error.getMessage()); }
    }

    @PluginMethod public void stopMedia(PluginCall call) {
        getContext().stopService(new Intent(getContext(), FloatMediaService.class));
        call.resolve();
    }

    static boolean keepAliveEnabled(Context context) {
        return context.getSharedPreferences("FloatSystem", Context.MODE_PRIVATE).getBoolean("keepAlive", false);
    }
    static void applyKeepAlive(Context context) {
        Intent intent=new Intent(context, FloatKeepAliveService.class);
        try {
            if (keepAliveEnabled(context)) ContextCompat.startForegroundService(context, intent);
            else context.stopService(intent);
        } catch (Exception error) { android.util.Log.e("FloatSystem", "keep-alive", error); }
    }

    @PluginMethod public void setKeepAlive(PluginCall call) {
        getContext().getSharedPreferences("FloatSystem", Context.MODE_PRIVATE).edit().putBoolean("keepAlive", call.getBoolean("enabled", false)).apply();
        applyKeepAlive(getContext());
        call.resolve();
    }
    @PluginMethod public void getKeepAlive(PluginCall call) {
        call.resolve(new JSObject().put("enabled", keepAliveEnabled(getContext())));
    }
}
