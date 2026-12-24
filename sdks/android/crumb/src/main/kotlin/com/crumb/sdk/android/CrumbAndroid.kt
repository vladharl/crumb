package com.crumb.sdk.android

import android.app.Activity
import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Bundle
import com.crumb.sdk.Crumb
import com.crumb.sdk.DeviceContext
import com.crumb.sdk.FileStore
import java.io.File
import java.util.Locale

/**
 * Crumb for Android. Call once, in Application.onCreate:
 *
 *     val crumb = CrumbAndroid.start(this, "https://crumb.example.com")
 *     crumb.identify(Identity.Token { api.crumbToken() })   // your backend signs it
 *     crumb.submit(FeedbackType.BUG, "Order screen freezes")
 *
 * Reports wait in a file in the app's private storage until they are sent.
 * The queue is sent at start, each time an activity comes to the front, and
 * when the network comes back.
 */
object CrumbAndroid {
    @Volatile private var instance: Crumb? = null

    @JvmStatic
    @JvmOverloads
    fun start(
        app: Application,
        baseUrl: String,
        workspace: String? = null,
        channel: String? = null,
    ): Crumb {
        instance?.let { return it }
        synchronized(this) {
            instance?.let { return it }
            val crumb = Crumb(
                baseUrl = baseUrl,
                store = FileStore(File(app.filesDir, "crumb-queue.json")),
                context = deviceContext(app, channel),
                workspace = workspace,
                voiceDir = File(app.filesDir, "crumb-files"),
                seenStore = FileStore(File(app.filesDir, "crumb-seen.json")),
            )
            app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
                override fun onActivityStarted(activity: Activity) = crumb.flush()
                override fun onActivityCreated(activity: Activity, state: Bundle?) {}
                override fun onActivityResumed(activity: Activity) {}
                override fun onActivityPaused(activity: Activity) {}
                override fun onActivityStopped(activity: Activity) {}
                override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
                override fun onActivityDestroyed(activity: Activity) {}
            })
            val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            // Needs ACCESS_NETWORK_STATE (in this library's manifest). Network back: send now.
            runCatching {
                cm?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: Network) = crumb.flush(force = true)
                })
            }
            crumb.flush()
            instance = crumb
            return crumb
        }
    }

    /** The instance start() made. */
    @JvmStatic
    fun get(): Crumb = instance ?: error("Crumb: call CrumbAndroid.start() in Application.onCreate")

    @JvmStatic
    fun deviceContext(context: Context, channel: String? = null): DeviceContext {
        val version = runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName
        }.getOrNull()
        val model = if (Build.MODEL.startsWith(Build.MANUFACTURER, ignoreCase = true)) Build.MODEL
        else "${Build.MANUFACTURER.replaceFirstChar { it.titlecase(Locale.ROOT) }} ${Build.MODEL}"
        return DeviceContext(
            platform = "android",
            os = "Android ${Build.VERSION.RELEASE}",
            device = model,
            appVersion = version,
            channel = channel,
            locale = Locale.getDefault().toLanguageTag(),
        )
    }
}
