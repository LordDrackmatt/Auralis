import fs from 'node:fs';
import path from 'node:path';

const androidRoot = path.resolve('android');
if (!fs.existsSync(androidRoot)) {
  console.error('android/ directory does not exist yet. Run npx cap add android first.');
  process.exit(1);
}

// 1. Configure AndroidManifest.xml (INTERNET, WAKE_LOCK, FOREGROUND_SERVICE_MEDIA_PLAYBACK, cleartext HTTP, SonoraPlaybackService)
const manifestPath = path.join(androidRoot, 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  const permissions = [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.ACCESS_WIFI_STATE',
    'android.permission.WAKE_LOCK',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    'android.permission.POST_NOTIFICATIONS',
  ];
  for (const perm of permissions) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace(
        '<application',
        `    <uses-permission android:name="${perm}" />\n\n    <application`,
      );
    }
  }

  if (!manifest.includes('android:usesCleartextTraffic')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="true"',
    );
  }

  if (!manifest.includes('SonoraPlaybackService')) {
    manifest = manifest.replace(
      '</application>',
      `        <service
            android:name=".SonoraPlaybackService"
            android:exported="false"
            android:foregroundServiceType="mediaPlayback" />
    </application>`,
    );
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Updated AndroidManifest.xml');
}

// 2. Copy Auralis icon PNGs into Android launcher mipmap directories
const resDir = path.join(androidRoot, 'app', 'src', 'main', 'res');
const icon512 = path.resolve('public', 'pwa-512x512.png');
const icon192 = path.resolve('public', 'pwa-192x192.png');
if (fs.existsSync(resDir) && fs.existsSync(icon512) && fs.existsSync(icon192)) {
  const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  if (fs.existsSync(anydpiDir)) {
    fs.rmSync(anydpiDir, { recursive: true, force: true });
  }
  const mipmaps = [
    ['mipmap-mdpi', icon192],
    ['mipmap-hdpi', icon192],
    ['mipmap-xhdpi', icon192],
    ['mipmap-xxhdpi', icon512],
    ['mipmap-xxxhdpi', icon512],
  ];
  for (const [folder, srcIcon] of mipmaps) {
    const targetDir = path.join(resDir, folder);
    fs.mkdirSync(targetDir, { recursive: true });
    for (const fileName of ['ic_launcher.png', 'ic_launcher_round.png']) {
      fs.copyFileSync(srcIcon, path.join(targetDir, fileName));
    }
  }
  console.log('Copied Auralis launcher icons into Android mipmap folders');
}

// 3. Configure visible system bars (clock, battery, phone navigation), WebView priority, and MediaSession foreground audio service
function walkDir(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkDir(full));
    else out.push(full);
  }
  return out;
}

const javaRoot = path.join(androidRoot, 'app', 'src', 'main', 'java');
const mainActivityPath = walkDir(javaRoot).find((f) => f.endsWith('MainActivity.java'));
if (mainActivityPath) {
  const existingCode = fs.readFileSync(mainActivityPath, 'utf8');
  const pkgMatch = existingCode.match(/^\s*package\s+([a-zA-Z0-9_.]+)\s*;/m);
  const pkgName = pkgMatch ? pkgMatch[1] : 'com.auralis.music';
  const activityDir = path.dirname(mainActivityPath);

  const serviceJava = `package ${pkgName};

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

public class SonoraPlaybackService extends Service {
    public static final String CHANNEL_ID = "auralis_playback";
    public static final int NOTIFICATION_ID = 1001;

    public static final String ACTION_UPDATE = "com.auralis.music.ACTION_UPDATE";
    public static final String ACTION_TOGGLE = "com.auralis.music.ACTION_TOGGLE";
    public static final String ACTION_NEXT = "com.auralis.music.ACTION_NEXT";
    public static final String ACTION_PREV = "com.auralis.music.ACTION_PREV";
    public static final String ACTION_STOP = "com.auralis.music.ACTION_STOP";

    public static final String EXTRA_PLAYING = "playing";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private MediaSession mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private boolean currentPlaying = false;
    private String currentTitle = "Auralis";
    private String currentArtist = "";

    private final AudioManager.OnAudioFocusChangeListener focusListener = focusChange -> {
        // Keep WebView timers and playback steady across transient system events;
        // pause only on explicit permanent audio focus loss.
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS) {
            MainActivity.dispatchMediaAction("pause");
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Auralis::AudioWakeLock");
            wakeLock.setReferenceCounted(false);
        }
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null) {
            int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
            wifiLock = wm.createWifiLock(mode, "Auralis::AudioWifiLock");
            wifiLock.setReferenceCounted(false);
        }

        mediaSession = new MediaSession(this, "AuralisMediaSession");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                MainActivity.dispatchMediaAction("play");
            }

            @Override
            public void onPause() {
                MainActivity.dispatchMediaAction("pause");
            }

            @Override
            public void onSkipToNext() {
                MainActivity.dispatchMediaAction("next");
            }

            @Override
            public void onSkipToPrevious() {
                MainActivity.dispatchMediaAction("prev");
            }

            @Override
            public void onStop() {
                MainActivity.dispatchMediaAction("pause");
            }
        });
        mediaSession.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && intent.getAction() != null) {
            String action = intent.getAction();
            if (ACTION_TOGGLE.equals(action)) {
                MainActivity.dispatchMediaAction("toggle");
                return START_STICKY;
            } else if (ACTION_NEXT.equals(action)) {
                MainActivity.dispatchMediaAction("next");
                return START_STICKY;
            } else if (ACTION_PREV.equals(action)) {
                MainActivity.dispatchMediaAction("prev");
                return START_STICKY;
            } else if (ACTION_STOP.equals(action)) {
                MainActivity.dispatchMediaAction("pause");
                abandonAudioFocus();
                releaseLocks();
                stopForegroundCompat(true);
                stopSelf();
                return START_NOT_STICKY;
            }
        }

        if (intent != null) {
            if (intent.hasExtra(EXTRA_PLAYING)) {
                currentPlaying = intent.getBooleanExtra(EXTRA_PLAYING, false);
            }
            String title = intent.getStringExtra(EXTRA_TITLE);
            if (title != null && !title.isEmpty()) {
                currentTitle = title;
            }
            String artist = intent.getStringExtra(EXTRA_ARTIST);
            if (artist != null) {
                currentArtist = artist;
            }
        }

        updateMediaSessionState();
        Notification notification = buildNotification();

        if (currentPlaying) {
            requestAudioFocus();
            acquireLocks();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } else {
            abandonAudioFocus();
            releaseLocks();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            stopForegroundCompat(false);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, notification);
            }
        }

        return START_STICKY;
    }

    private void updateMediaSessionState() {
        if (mediaSession == null) return;
        MediaMetadata metadata = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
            .putString(
                MediaMetadata.METADATA_KEY_ARTIST,
                currentArtist.isEmpty() ? "Auralis" : currentArtist
            )
            .putString(MediaMetadata.METADATA_KEY_ALBUM, "Auralis")
            .build();
        mediaSession.setMetadata(metadata);

        long actions =
            PlaybackState.ACTION_PLAY
            | PlaybackState.ACTION_PAUSE
            | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT
            | PlaybackState.ACTION_SKIP_TO_PREVIOUS
            | PlaybackState.ACTION_STOP;
        int state = currentPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
        PlaybackState playbackState = new PlaybackState.Builder()
            .setActions(actions)
            .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, currentPlaying ? 1.0f : 0.0f)
            .build();
        mediaSession.setPlaybackState(playbackState);
    }

    private void requestAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest == null) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build();
                    audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(attrs)
                        .setWillPauseWhenDucked(false)
                        .setOnAudioFocusChangeListener(focusListener)
                        .build();
                }
                audioManager.requestAudioFocus(audioFocusRequest);
            } else {
                audioManager.requestAudioFocus(
                    focusListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN
                );
            }
        } catch (Exception ignored) {
        }
    }

    private void abandonAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest != null) {
                audioManager.abandonAudioFocusRequest(audioFocusRequest);
            } else {
                audioManager.abandonAudioFocus(focusListener);
            }
        } catch (Exception ignored) {
        }
    }

    private void stopForegroundCompat(boolean removeNotification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(removeNotification ? STOP_FOREGROUND_REMOVE : STOP_FOREGROUND_DETACH);
        } else {
            stopForeground(removeNotification);
        }
    }

    private void acquireLocks() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire();
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
            if (wifiLock != null && wifiLock.isHeld()) {
                wifiLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        PendingIntent prevIntent = serviceActionIntent(ACTION_PREV, 1);
        PendingIntent toggleIntent = serviceActionIntent(ACTION_TOGGLE, 2);
        PendingIntent nextIntent = serviceActionIntent(ACTION_NEXT, 3);

        int smallIcon = getApplicationInfo().icon != 0
            ? getApplicationInfo().icon
            : android.R.drawable.ic_media_play;
        String subtitle = currentArtist.isEmpty() ? "Reproduciendo en Auralis" : currentArtist;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && mediaSession != null) {
            Notification.MediaStyle mediaStyle = new Notification.MediaStyle()
                .setMediaSession(mediaSession.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2);

            return new Notification.Builder(this, CHANNEL_ID)
                .setContentTitle(currentTitle)
                .setContentText(subtitle)
                .setSmallIcon(smallIcon)
                .setContentIntent(contentIntent)
                .setOngoing(currentPlaying)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setStyle(mediaStyle)
                .addAction(new Notification.Action.Builder(
                    android.R.drawable.ic_media_previous, "Anterior", prevIntent).build())
                .addAction(new Notification.Action.Builder(
                    currentPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                    currentPlaying ? "Pausar" : "Reproducir",
                    toggleIntent).build())
                .addAction(new Notification.Action.Builder(
                    android.R.drawable.ic_media_next, "Siguiente", nextIntent).build())
                .build();
        }

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(currentTitle)
            .setContentText(subtitle)
            .setSmallIcon(smallIcon)
            .setContentIntent(contentIntent)
            .setOngoing(currentPlaying)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(android.R.drawable.ic_media_previous, "Anterior", prevIntent)
            .addAction(
                currentPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                currentPlaying ? "Pausar" : "Reproducir",
                toggleIntent
            )
            .addAction(android.R.drawable.ic_media_next, "Siguiente", nextIntent)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build();
    }

    private PendingIntent serviceActionIntent(String action, int requestCode) {
        Intent intent = new Intent(this, SonoraPlaybackService.class);
        intent.setAction(action);
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Reproducción de audio",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Mantiene la música de Auralis sonando con la pantalla bloqueada o en segundo plano.");
            channel.setShowBadge(false);
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    @Override
    public void onDestroy() {
        abandonAudioFocus();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        releaseLocks();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
`;

  const mainActivityJava = `package ${pkgName};

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.lang.ref.WeakReference;

public class MainActivity extends BridgeActivity {
    private static WeakReference<MainActivity> sInstance;
    private volatile boolean isAudioPlaying = false;

    public static void dispatchMediaAction(String action) {
        MainActivity act = sInstance != null ? sInstance.get() : null;
        if (act == null) return;
        act.runOnUiThread(() -> {
            if (act.getBridge() != null && act.getBridge().getWebView() != null) {
                String safe = action == null ? "" : action.replace("'", "");
                act.getBridge().getWebView().evaluateJavascript(
                    "window.__sonoraMediaAction && window.__sonoraMediaAction('" + safe + "')",
                    null
                );
            }
        });
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        sInstance = new WeakReference<>(this);
        configureSystemBars();
        configureWebView();
        requestNotificationPermissionIfNeeded();
    }

    @Override
    public void onResume() {
        super.onResume();
        sInstance = new WeakReference<>(this);
        configureSystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            configureSystemBars();
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        if (isAudioPlaying && this.getBridge() != null && this.getBridge().getWebView() != null) {
            this.getBridge().getWebView().onResume();
            this.getBridge().getWebView().resumeTimers();
        }
    }

    @Override
    public void onStop() {
        super.onStop();
        if (isAudioPlaying && this.getBridge() != null && this.getBridge().getWebView() != null) {
            this.getBridge().getWebView().onResume();
            this.getBridge().getWebView().resumeTimers();
        }
    }

    private void configureSystemBars() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, true);
        window.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        window.clearFlags(WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS);
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(0xFF09090B);
        window.setNavigationBarColor(0xFF09090B);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
            window,
            window.getDecorView()
        );
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
            controller.show(WindowInsetsCompat.Type.systemBars());
        }
    }

    private void configureWebView() {
        if (this.getBridge() == null || this.getBridge().getWebView() == null) return;
        WebView webView = this.getBridge().getWebView();
        WebSettings settings = webView.getSettings();
        settings.setMediaPlaybackRequiresUserGesture(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }
        webView.addJavascriptInterface(new NativeAudioBridge(), "SonoraNativeAudio");
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                    this,
                    new String[] { Manifest.permission.POST_NOTIFICATIONS },
                    101
                );
            }
        }
    }

    private class NativeAudioBridge {
        @JavascriptInterface
        public void setPlaybackState(boolean playing, String title, String artist) {
            isAudioPlaying = playing;
            Intent serviceIntent = new Intent(MainActivity.this, SonoraPlaybackService.class);
            serviceIntent.setAction(SonoraPlaybackService.ACTION_UPDATE);
            serviceIntent.putExtra(SonoraPlaybackService.EXTRA_PLAYING, playing);
            serviceIntent.putExtra(SonoraPlaybackService.EXTRA_TITLE, title != null ? title : "Auralis");
            serviceIntent.putExtra(SonoraPlaybackService.EXTRA_ARTIST, artist != null ? artist : "");
            try {
                if (playing) {
                    ContextCompat.startForegroundService(MainActivity.this, serviceIntent);
                } else {
                    startService(serviceIntent);
                }
            } catch (Exception ignored) {
            }
        }
    }
}
`;

  fs.writeFileSync(path.join(activityDir, 'SonoraPlaybackService.java'), serviceJava, 'utf8');
  fs.writeFileSync(mainActivityPath, mainActivityJava, 'utf8');
  console.log('Configured MainActivity.java and SonoraPlaybackService.java for visible system bars & MediaSession background audio');
}
