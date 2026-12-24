package com.crumb.sdk.android

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.AttributeSet
import android.util.TypedValue
import android.view.Gravity
import android.view.PixelCopy
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import com.crumb.sdk.Look
import com.crumb.sdk.Words
import java.io.File
import java.util.Locale

/**
 * The ready-made screens: a list of the customer's requests, a form and a
 * conversation, in your workspace's color. Plain Android views, so they work
 * in any app, Compose included, and add no library.
 *
 *     CrumbUi.open(activity)              // their requests
 *     CrumbUi.openForm(activity)          // straight to the form
 *     CrumbUi.openRequest(activity, "FB-12")
 */
object CrumbUi {
    /** Your color, such as "#5B2EE5". Null: the color picked in Crumb. */
    @JvmStatic var accent: String? = null

    /** Offer a picture of the screen under the form. It is sent only when the customer adds it. */
    @JvmStatic var offerScreenshot: Boolean = true

    /** A language tag, such as "fr". Null: the phone's language. */
    @JvmStatic var language: String? = null

    internal const val FORM = "form"
    internal const val REQUEST = "request"

    // The screen under the form, taken before it opens. In memory until added.
    @Volatile internal var shot: Bitmap? = null

    @JvmStatic fun open(activity: Activity) = start(activity) {}
    @JvmStatic fun openForm(activity: Activity) = start(activity) { putExtra(FORM, true) }
    @JvmStatic fun openRequest(activity: Activity, shortId: String) = start(activity) { putExtra(REQUEST, shortId) }

    private fun start(activity: Activity, extras: Intent.() -> Unit) {
        val go = { activity.startActivity(Intent(activity, CrumbActivity::class.java).apply(extras)) }
        shot = null
        if (offerScreenshot) capture(activity) { shot = it; go() } else go()
    }

    private fun capture(activity: Activity, done: (Bitmap?) -> Unit) {
        val window = activity.window
        val v = window.decorView
        // A window marked secure must not be copied.
        val secure = window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0
        if (secure || v.width == 0 || v.height == 0) return done(null)
        val scale = minOf(1f, 1600f / maxOf(v.width, v.height))
        val bmp = runCatching {
            Bitmap.createBitmap((v.width * scale).toInt(), (v.height * scale).toInt(), Bitmap.Config.ARGB_8888)
        }.getOrNull() ?: return done(null)
        if (Build.VERSION.SDK_INT >= 26) {
            val main = Handler(Looper.getMainLooper())
            var answered = false
            val once = { b: Bitmap? -> if (!answered) { answered = true; done(b) } }
            // The form opens even if the copy never answers.
            main.postDelayed({ once(null) }, 400)
            runCatching {
                PixelCopy.request(window, bmp, { r -> once(if (r == PixelCopy.SUCCESS) bmp else null) }, main)
            }.onFailure { once(null) }
        } else {
            done(runCatching { v.draw(Canvas(bmp).apply { scale(scale, scale) }); bmp }.getOrNull())
        }
    }

    internal fun words() = Words(language ?: Locale.getDefault().toLanguageTag())

    internal fun look(context: Context): Look {
        val dark = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        return Look.of(accent ?: prefs(context).getString("accent", null), dark)
    }

    // The workspace's color and voice setting from last time, so the screens don't change color as they open.
    internal fun prefs(context: Context) = context.getSharedPreferences("crumb-ui", Context.MODE_PRIVATE)

    internal fun remember(context: Context, p: com.crumb.sdk.Profile) =
        prefs(context).edit().putString("accent", p.accent ?: "").putBoolean("voice", p.voice).apply()

    internal fun filesDir(context: Context) = File(context.cacheDir, "crumb-ui").apply { mkdirs() }
}

/**
 * A "Feedback" button that opens the screens, with a dot when your team has
 * answered. Use it in a layout, or in Compose with
 * `AndroidView({ CrumbButton(it) })`.
 */
class CrumbButton @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : LinearLayout(context, attrs) {
    private val label = TextView(context)
    private val dot = View(context)
    private var stop: (() -> Unit)? = null
    private val main = Handler(Looper.getMainLooper())

    init {
        val ui = Kit(context, CrumbUi.look(context))
        val words = CrumbUi.words()
        paint()
        orientation = HORIZONTAL
        gravity = Gravity.CENTER
        minimumHeight = ui.dp(48)
        setPadding(ui.dp(20), 0, ui.dp(20), 0)
        label.text = words["feedback"]
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        label.typeface = MEDIUM
        dot.visibility = GONE
        addView(label)
        addView(dot, LayoutParams(ui.dp(9), ui.dp(9)).apply { marginStart = ui.dp(8) })
        isClickable = true
        isFocusable = true
        contentDescription = words["feedback"]
        setOnClickListener { activity(context)?.let { CrumbUi.open(it) } }
    }

    private fun paint() {
        val ui = Kit(context, CrumbUi.look(context))
        background = ui.ripple(ui.look.fill, 24f)
        label.setTextColor(ui.look.onFill)
        dot.background = ui.round(ui.look.onFill, 5f)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        refresh()
        stop = runCatching { CrumbAndroid.get().subscribe { main.post { refresh() } } }.getOrNull()
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (hasWindowFocus) refresh()
    }

    override fun onDetachedFromWindow() {
        stop?.invoke()
        stop = null
        super.onDetachedFromWindow()
    }

    private var last = 0L
    private var queued = false
    private fun refresh() {
        val crumb = runCatching { CrumbAndroid.get() }.getOrNull() ?: return
        // Every save of the queue lands here, so ask the server at most every 5 s.
        val now = android.os.SystemClock.elapsedRealtime()
        val wait = if (last == 0L) 0 else last + 5_000 - now
        if (wait > 0) {
            if (!queued) { queued = true; main.postDelayed({ queued = false; if (isAttachedToWindow) refresh() }, wait) }
            return
        }
        last = now
        Thread {
            val n = runCatching { crumb.unreadCount() }.getOrNull()
            if (n == null) { main.post { last = 0 }; return@Thread }
            // The first run learns the workspace's color here.
            if (!CrumbUi.prefs(context).contains("accent")) runCatching { CrumbUi.remember(context, crumb.profile()) }
            main.post {
                paint()
                dot.visibility = if (n > 0) VISIBLE else GONE
                val words = CrumbUi.words()
                contentDescription = if (n > 0) "${words["feedback"]}, ${words["newReply"]}" else words["feedback"]
            }
        }.start()
    }

    private tailrec fun activity(c: Context?): Activity? = when (c) {
        is Activity -> c
        is ContextWrapper -> activity(c.baseContext)
        else -> null
    }
}

internal val MEDIUM: Typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)

/** Small parts the screens share: sizes, shapes and drawn icons. */
internal class Kit(private val context: Context, val look: Look) {
    fun dp(v: Number) = (v.toFloat() * context.resources.displayMetrics.density + 0.5f).toInt()

    fun round(color: Int, radius: Float, stroke: Int? = null) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        stroke?.let { setStroke(dp(1), it) }
    }

    fun ripple(color: Int, radius: Float, stroke: Int? = null) =
        RippleDrawable(ColorStateList.valueOf(0x22808080), round(color, radius, stroke), round(0xFF000000.toInt(), radius))
}

/** Line icons, drawn on a 24 by 24 grid, so the library ships no resources. */
internal class Icon(private val kind: String, color: Int, private val density: Float) : Drawable() {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color
        style = Paint.Style.STROKE
        strokeWidth = 1.9f
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    override fun getIntrinsicWidth() = (24 * density).toInt()
    override fun getIntrinsicHeight() = (24 * density).toInt()

    override fun draw(c: Canvas) {
        val s = c.save()
        c.translate(bounds.left.toFloat(), bounds.top.toFloat())
        c.scale(bounds.width() / 24f, bounds.height() / 24f)
        fun lines(vararg p: Float, close: Boolean = false) = c.drawPath(Path().apply {
            moveTo(p[0], p[1])
            for (i in 2 until p.size step 2) lineTo(p[i], p[i + 1])
            if (close) close()
        }, paint)
        when (kind) {
            "back" -> lines(14.5f, 5f, 7.5f, 12f, 14.5f, 19f)
            "close" -> { lines(6f, 6f, 18f, 18f); lines(18f, 6f, 6f, 18f) }
            "down" -> lines(7f, 10f, 12f, 15f, 17f, 10f)
            "send" -> { lines(12f, 19f, 12f, 5f); lines(6f, 11f, 12f, 5f, 18f, 11f) }
            "check" -> lines(5f, 12.5f, 10f, 17.5f, 19f, 7f)
            "photo" -> {
                c.drawRoundRect(3.5f, 5f, 20.5f, 19f, 3f, 3f, paint)
                c.drawCircle(8.7f, 9.8f, 1.5f, paint)
                lines(4.5f, 17f, 9.5f, 13f, 12.5f, 15.5f, 15.5f, 12.5f, 20f, 16.5f)
            }
            "mic" -> {
                c.drawRoundRect(9f, 3.5f, 15f, 14f, 3f, 3f, paint)
                c.drawArc(5.5f, 5f, 18.5f, 17.5f, 0f, 180f, false, paint)
                lines(12f, 17.5f, 12f, 20.5f)
            }
            "file" -> { lines(7f, 3.5f, 14f, 3.5f, 18f, 7.5f, 18f, 20.5f, 7f, 20.5f, close = true); lines(14f, 3.5f, 14f, 7.5f, 18f, 7.5f) }
        }
        c.restoreToCount(s)
    }

    override fun setAlpha(alpha: Int) { paint.alpha = alpha }
    override fun setColorFilter(f: ColorFilter?) { paint.colorFilter = f }
    @Deprecated("Deprecated in Java") override fun getOpacity() = PixelFormat.TRANSLUCENT
}
