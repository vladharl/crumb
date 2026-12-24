package com.crumb.demo

import android.content.Intent
import android.net.ConnectivityManager
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Drives the ready-made screens in the demo app. Start the stand-in first:
 * node sdks/demo/server.mjs. Pictures land in the app's external files folder.
 */
@RunWith(AndroidJUnit4::class)
class ScreensTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(inst)
    private val app = inst.targetContext

    @Before fun reset() {
        network(true)
        server("reset")
        device.executeShellCommand("cmd uimode night no")
        val i = app.packageManager.getLaunchIntentForPackage(app.packageName)!!
        app.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK or Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    @After fun after() {
        network(true)
        device.executeShellCommand("cmd uimode night no")
        device.executeShellCommand("settings put system font_scale 1.0")
    }

    private fun server(ask: String) =
        (URL("http://10.0.2.2:4700/__$ask").openConnection() as HttpURLConnection).run { check(responseCode == 200); disconnect() }

    private fun network(on: Boolean) {
        val s = if (on) "enable" else "disable"
        device.executeShellCommand("svc wifi $s")
        device.executeShellCommand("svc data $s")
        // The commands return before the phone has switched.
        val cm = app.getSystemService(ConnectivityManager::class.java)
        val until = System.currentTimeMillis() + 10_000
        while ((cm.activeNetwork != null) != on && System.currentTimeMillis() < until) Thread.sleep(200)
        // The Android 7 emulator can't turn its network off: the server drops the calls there.
        if (Build.VERSION.SDK_INT < 26) server(if (on) "up" else "down")
        else assertEquals("network on", on, cm.activeNetwork != null)
        if (on) Thread.sleep(1500)
    }

    private fun see(by: BySelector, ms: Long = 10_000): UiObject2 = device.wait(Until.findObject(by), ms).also { if (it == null) fail("$by is not on the screen: ${words()}") }
    private fun words() = device.findObjects(By.pkg(app.packageName)).mapNotNull { runCatching { it.text ?: it.contentDescription }.getOrNull() }
    private fun shot(name: String) {
        Thread.sleep(500)
        device.takeScreenshot(File(app.getExternalFilesDir(null), "$name.png"))
    }
    private fun openHome() { see(By.descStartsWith("Feedback")).click(); see(By.text("Your feedback")) }
    private fun openForm() { openHome(); see(By.text("Share feedback")).click(); see(By.descStartsWith("Type:")) }
    // Android 7 shows a test the hint as the empty field's text.
    private fun field(hint: String) = if (Build.VERSION.SDK_INT >= 26) By.hint(hint) else By.text(hint)
    private fun type(hint: String, words: String) { see(field(hint)).text = words }

    @Test fun readAndAnswer() {
        see(By.desc("Feedback, New reply"))
        shot("1-button")
        openHome()
        see(By.textContains("The order screen freezes"))
        shot("2-home")
        see(By.textContains("The order screen freezes")).click()
        see(By.textContains("Does it also happen"))
        shot("3-conversation")
        val box = see(field("Reply…"))
        box.click()
        box.text = "Yes, also with half of it."
        shot("4-reply-typed")
        see(By.desc("Send")).click()
        assertTrue(device.wait(Until.hasObject(By.clazz("android.widget.TextView").text("Yes, also with half of it.")), 10_000))
        shot("5-reply-sent")
        see(By.desc("Back")).click()
        see(By.text("Share feedback"))
        assertNull(device.findObject(By.text("New reply")))
    }

    @Test fun reportWithScreenshot() {
        openForm()
        see(By.text("Send")).click()
        see(By.text("Add a one-line title."))
        see(By.descStartsWith("Type:")).click()
        see(By.text("Question"))
        shot("6-type-menu")
        see(By.text("Bug")).click()
        type("Title", "Totals are cut off")
        type("Details (optional)", "On the order list.")
        see(By.desc("Add photo")).click()
        see(By.text("This screen"))
        shot("7-photo-menu")
        see(By.text("This screen")).click()
        see(By.descStartsWith("Remove"))
        shot("8-form")
        see(By.text("Send")).click()
        see(By.text("Feedback sent"))
        see(By.text("Totals are cut off"))
        shot("9-sent")
    }

    @Test fun voiceNote() {
        device.executeShellCommand("pm grant ${app.packageName} android.permission.RECORD_AUDIO")
        openForm()
        see(By.desc("Voice note")).click()
        see(By.text("Stop"))
        Thread.sleep(3000)
        shot("10-recording")
        see(By.text("Stop")).click()
        see(By.textStartsWith("Turning your recording"))
        shot("11-working")
        see(By.textStartsWith("Tips are missing"), 15_000)
        see(By.desc("Type: Bug"))
        shot("12-filled-in")
        see(By.text("Send")).click()
        see(By.text("Feedback sent"))
    }

    @Test fun offline() {
        see(By.descStartsWith("Feedback"))
        network(false)
        openForm()
        type("Title", "Written in the tunnel")
        see(By.text("Send")).click()
        see(By.textStartsWith("Saved."), 20_000)
        see(By.text("Waiting to send"))
        shot("13-offline")
        network(true)
        assertTrue(device.wait(Until.gone(By.text("Waiting to send")), 30_000))
        see(By.text("Written in the tunnel"))
        shot("14-sent-later")
    }

    @Test fun darkAndLargeText() {
        device.executeShellCommand("settings put system font_scale 1.6")
        device.executeShellCommand("cmd uimode night yes")
        Thread.sleep(1500)
        openHome()
        see(By.textContains("The order screen freezes"))
        shot("15-dark-large-home")
        see(By.textContains("The order screen freezes")).click()
        see(By.textContains("Does it also happen"))
        shot("16-dark-large-conversation")
        see(By.desc("Back")).click()
        see(By.text("Share feedback")).click()
        see(By.descStartsWith("Type:")).click()
        shot("17-dark-large-form")
    }
}
