package com.crumb.demo

import android.app.Activity
import android.app.Application
import android.graphics.Typeface
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.TextView
import com.crumb.sdk.Identity
import com.crumb.sdk.android.CrumbAndroid
import com.crumb.sdk.android.CrumbButton

/** Talks to sdks/demo/server.mjs on this computer (10.0.2.2 from an emulator). */
class DemoApp : Application() {
    override fun onCreate() {
        super.onCreate()
        CrumbAndroid.start(this, "http://10.0.2.2:4700", channel = "beta").identify(Identity.Token { "demo" })
    }
}

class OrdersActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val dp = resources.displayMetrics.density
        fun line(s: String, size: Float, bold: Boolean = false) = TextView(this).apply {
            text = s
            textSize = size
            if (bold) typeface = Typeface.DEFAULT_BOLD
        }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            fitsSystemWindows = true
            setPadding((20 * dp).toInt(), (20 * dp).toInt(), (20 * dp).toInt(), (20 * dp).toInt())
            for ((id, who, sum) in listOf(Triple("1184", "Corner Table", "$86.20"), Triple("1183", "Elm Street Office", "$214.00"), Triple("1182", "R. Okafor", "$31.75"))) {
                addView(line(who, 18f, true))
                addView(line("Order $id, $sum", 15f).apply { setPadding(0, 0, 0, (24 * dp).toInt()) })
            }
            addView(View(context), LinearLayout.LayoutParams(1, 0, 1f))
            addView(CrumbButton(context), LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { gravity = Gravity.END })
        })
    }
}
