package app.ii.phone;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.ServerPath;
import app.ii.phone.update.ResourceStore;
import app.ii.phone.update.ResourcePackage;
import java.io.*;
import java.security.cert.CertificateFactory;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
 private ResourceStore resources;
 private final Handler updateWatchdog=new Handler(Looper.getMainLooper());
 public ResourceStore getResourceStore(){if(resources==null)throw new IllegalStateException("资源更新入口初始化失败，请使用内置版本");return resources;}
 @Override public void onCreate(Bundle state) {
  registerPlugin(FloatSystemPlugin.class);
  registerPlugin(FloatUpdatesPlugin.class);
  registerPlugin(FloatGalleryPlugin.class);
  registerPlugin(FloatCallAudioPlugin.class);
  registerPlugin(CloudReminderPlugin.class);
  // Do not let the generic WebView plugin restore a stale path after a native update.
  getSharedPreferences("CapWebViewSettings",MODE_PRIVATE).edit().remove("serverBasePath").apply();
  try {
   android.content.pm.PackageInfo info=getPackageManager().getPackageInfo(getPackageName(),android.content.pm.PackageManager.GET_SIGNATURES);
   JSONObject baseline=new JSONObject(new String(ResourcePackage.readLimited(getAssets().open("float-bundle.json"),1024*1024),java.nio.charset.StandardCharsets.UTF_8));
   java.security.PublicKey key=CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(info.signatures[0].toByteArray())).getPublicKey();
   resources=new ResourceStore(new File(getFilesDir(),"float-resource-updates"),info.versionCode,getPackageName(),baseline.getString("digest"),relative->getAssets().open("public/"+relative),key);
   resources.prepareStartup();String path=resources.activePath();
   bridgeBuilder.setServerPath(new ServerPath(path==null?ServerPath.PathType.ASSET_PATH:ServerPath.PathType.BASE_PATH,path==null?"public":path));
  } catch(Exception error) { android.util.Log.e("FloatUpdates","Using bundled resources",error);bridgeBuilder.setServerPath(new ServerPath(ServerPath.PathType.ASSET_PATH,"public")); }
  super.onCreate(state);
  // Keep the page's process at full priority off-screen: it is the music player.
  if (android.os.Build.VERSION.SDK_INT >= 26) bridge.getWebView().setRendererPriorityPolicy(android.webkit.WebView.RENDERER_PRIORITY_IMPORTANT, false);
  FloatSystemPlugin.applyKeepAlive(this);
  FloatSystemPlugin.openChat(getIntent());
  // Android 15 draws edge-to-edge and no longer shrinks the window for the keyboard. Shrink the
  // content here, once, so the page never has to move itself and then move back.
  androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content), (view, insets) -> {
   if (android.os.Build.VERSION.SDK_INT < 35) return insets;
   view.setPadding(0, 0, 0, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom);
   return new WindowInsetsCompat.Builder(insets).setInsets(WindowInsetsCompat.Type.ime(), androidx.core.graphics.Insets.NONE).build();
  });
  WindowCompat.setDecorFitsSystemWindows(getWindow(), true);
  WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
  controller.hide(WindowInsetsCompat.Type.statusBars());
  controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
 }
 public void applyResource(){
  try {
   String path=getResourceStore().activePath();if(path==null)bridge.setServerAssetPath("public");else bridge.setServerBasePath(path);
   updateWatchdog.removeCallbacksAndMessages(null);
   JSONObject state=resources.getState();if(!state.optBoolean("pending"))return;
   String candidate=state.getJSONObject("active").getString("resourceId");
   updateWatchdog.postDelayed(()->{try{if(resources.rollbackIfPending(candidate))applyResource();}catch(Exception error){android.util.Log.e("FloatUpdates","Rollback failed",error);}},90000);
  }catch(Exception error){android.util.Log.e("FloatUpdates","Resource activation failed",error);try{resources.rollback();String fallback=resources.activePath();if(fallback==null)bridge.setServerAssetPath("public");else bridge.setServerBasePath(fallback);}catch(Exception ignored){}}
 }
 @Override protected void onNewIntent(android.content.Intent intent){super.onNewIntent(intent);FloatSystemPlugin.openChat(intent);}
 @Override public void onDestroy(){updateWatchdog.removeCallbacksAndMessages(null);super.onDestroy();}
}
