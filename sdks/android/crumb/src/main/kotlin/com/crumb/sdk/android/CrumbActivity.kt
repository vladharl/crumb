package com.crumb.sdk.android

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.graphics.Typeface
import android.media.ExifInterface
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.MediaStore
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.text.format.DateUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import com.crumb.sdk.Crumb
import com.crumb.sdk.CrumbException
import com.crumb.sdk.FeedbackThread
import com.crumb.sdk.FeedbackType
import com.crumb.sdk.FileInput
import com.crumb.sdk.Look
import com.crumb.sdk.MyRequest
import com.crumb.sdk.SubmitState
import com.crumb.sdk.ThreadMessage
import com.crumb.sdk.WaitingReport
import com.crumb.sdk.Words
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors

/** The screens CrumbUi opens. Not for direct use. */
class CrumbActivity : Activity() {
    private lateinit var look: Look
    private lateinit var kit: Kit
    private lateinit var words: Words
    private lateinit var root: FrameLayout
    private lateinit var page: LinearLayout
    private val crumb: Crumb? by lazy { runCatching { CrumbAndroid.get() }.getOrNull() }
    private val pool = Executors.newFixedThreadPool(3)
    private var stopListening: (() -> Unit)? = null

    private sealed interface Screen
    private data object Home : Screen
    private data object Form : Screen
    private data class Conversation(val id: String) : Screen

    private var screen: Screen = Home
    private var startedOnForm = false

    // Home
    private var requests: List<MyRequest>? = null
    private var waiting: List<WaitingReport> = emptyList()
    private var problem: String? = null
    private var notice: String? = null

    // Form. Kept while the customer looks at another screen.
    private var type = FeedbackType.IDEA
    private var titleText = ""
    private var detailsText = ""
    private val pictures = mutableListOf<File>()
    private var voice: File? = null
    private var voiceMs = 0L
    private var formNote: String? = null
    private var noteView: View? = null
    private var menu: View? = null

    private enum class Mic { OFF, RECORDING, WORKING }
    private var mic = Mic.OFF
    private var recorder: MediaRecorder? = null
    private var recordStart = 0L
    private var draftNumber = 0
    private var busy = false

    // Conversation
    private var thread: FeedbackThread? = null
    private var replyText = ""
    private val replyPictures = mutableListOf<File>()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        words = CrumbUi.words()
        root = FrameLayout(this)
        look = CrumbUi.look(this)
        kit = Kit(this, look)
        page = column()
        root.addView(page, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        restyle()
        setContentView(root)
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            root.setOnApplyWindowInsetsListener { v, insets ->
                val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                v.setPadding(i.left, i.top, i.right, i.bottom)
                WindowInsets.CONSUMED
            }
        }
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
        }
        if (state != null) restore(state) else {
            val id = intent.getStringExtra(CrumbUi.REQUEST)
            screen = if (id != null) Conversation(id) else if (intent.getBooleanExtra(CrumbUi.FORM, false)) Form else Home
            startedOnForm = screen == Form
        }
        stopListening = crumb?.subscribe { runOnUiThread { if (screen == Home) loadWaiting() } }
        show(screen)
        background({ crumb?.profile() }) { p ->
            p ?: return@background
            val before = look
            CrumbUi.remember(this, p)
            restyle()
            if (look != before || screen == Form) draw()
        }
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putString("screen", when (val s = screen) { Home -> ""; Form -> "form"; is Conversation -> "id:" + s.id })
        out.putBoolean("startedOnForm", startedOnForm)
        out.putString("type", type.name)
        out.putString("title", titleText)
        out.putString("details", detailsText)
        out.putString("reply", replyText)
        out.putStringArrayList("pictures", ArrayList(pictures.map { it.path }))
        out.putStringArrayList("replyPictures", ArrayList(replyPictures.map { it.path }))
        out.putString("voice", voice?.path)
        out.putLong("voiceMs", voiceMs)
    }

    private fun restore(b: Bundle) {
        val s = b.getString("screen").orEmpty()
        screen = if (s == "form") Form else if (s.startsWith("id:")) Conversation(s.drop(3)) else Home
        startedOnForm = b.getBoolean("startedOnForm")
        type = FeedbackType.valueOf(b.getString("type") ?: "IDEA")
        titleText = b.getString("title").orEmpty()
        detailsText = b.getString("details").orEmpty()
        replyText = b.getString("reply").orEmpty()
        b.getStringArrayList("pictures")?.map(::File)?.filterTo(pictures) { it.exists() }
        b.getStringArrayList("replyPictures")?.map(::File)?.filterTo(replyPictures) { it.exists() }
        voice = b.getString("voice")?.let(::File)?.takeIf { it.exists() }
        voiceMs = b.getLong("voiceMs")
    }

    override fun onConfigurationChanged(c: android.content.res.Configuration) {
        super.onConfigurationChanged(c)
        restyle()
        draw()
    }

    override fun onStop() {
        super.onStop()
        // Never record in the background.
        if (mic == Mic.RECORDING) stopRecording()
    }

    override fun onDestroy() {
        stopListening?.invoke()
        runCatching { recorder?.release() }
        recorder = null
        pool.shutdownNow()
        if (isFinishing) {
            CrumbUi.shot = null
            (pictures + replyPictures + listOfNotNull(voice)).forEach { it.delete() }
        }
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = goBack()

    private fun goBack() {
        when {
            menu != null -> closeMenu()
            screen == Home || (screen == Form && startedOnForm) -> finish()
            screen is Conversation && intent.hasExtra(CrumbUi.REQUEST) -> finish()
            else -> { if (mic != Mic.OFF) cancelVoice(); show(Home) }
        }
    }

    private fun restyle() {
        look = CrumbUi.look(this)
        kit = Kit(this, look)
        root.setBackgroundColor(look.ground)
        val light = look.ground == 0xFFFFFFFF.toInt()
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT >= 30) {
            val bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.decorView.windowInsetsController?.setSystemBarsAppearance(if (light) bars else 0, bars)
            window.statusBarColor = 0
            window.navigationBarColor = 0
        } else {
            window.statusBarColor = if (light && Build.VERSION.SDK_INT < 23) 0xFF000000.toInt() else look.ground
            window.decorView.systemUiVisibility = if (light) View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR else 0
        }
    }

    // ── moving between screens ──────────────────────────────────────

    private fun show(next: Screen) {
        hideKeyboard()
        closeMenu()
        problem = null
        if (next is Conversation && (screen as? Conversation)?.id != next.id) { thread = null; replyText = ""; replyPictures.clear() }
        screen = next
        draw()
        when (next) {
            Home -> loadHome()
            Form -> notice = null
            is Conversation -> loadThread(next.id)
        }
    }

    private fun draw() {
        page.removeAllViews()
        when (val s = screen) {
            Home -> drawHome()
            Form -> drawForm()
            is Conversation -> drawConversation(s.id)
        }
    }

    // ── home: their requests ────────────────────────────────────────

    private fun loadHome() {
        loadWaiting()
        // Someone is looking: don't make them wait for the next try.
        background({ need().run { if (waiting().isNotEmpty()) flush(force = true) } }, {}) {}
        background({ need().myRequests() }, { problem = words.error(it); if (screen == Home) draw() }) {
            requests = it
            problem = null
            if (screen == Home) draw()
        }
    }

    private fun loadWaiting() = background({ need().waiting() }, {}) {
        val sent = it.size < waiting.size
        val changed = it != waiting
        waiting = it
        if (screen != Home || !changed) return@background
        draw()
        if (sent) loadHome()
    }

    private fun drawHome() {
        page.addView(header("close", words["yourFeedback"]))
        val list = column(16, 8)
        notice?.let { list.addView(banner(it), rowParams(12)) }
        waiting.forEach { w -> list.addView(row(w.title, words["waiting"], false, null), rowParams(10)) }
        val mine = requests
        when {
            mine == null && problem != null -> list.addView(failure(problem!!) { problem = null; draw(); loadHome() })
            mine == null -> list.addView(spinner(), LinearLayout.LayoutParams(MATCH_PARENT, kit.dp(120)))
            mine.isEmpty() && waiting.isEmpty() -> list.addView(text(words["noRequests"], 16f, look.muted).apply {
                gravity = Gravity.CENTER
                setPadding(0, kit.dp(72), 0, 0)
            })
            else -> mine.forEach { r ->
                val status = words["status_" + r.status]
                val line = if (r.unread) words["newReply"] else "$status · ${ago(r.updatedAt)}"
                list.addView(row(r.title, line, r.unread) { show(Conversation(r.shortId)) }, rowParams(10))
            }
        }
        page.addView(scroll(list), LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        val foot = column(16, 12)
        foot.addView(button(words["shareFeedback"]) { show(Form) }, LinearLayout.LayoutParams(MATCH_PARENT, kit.dp(52)))
        page.addView(foot)
    }

    private fun row(title: String, line: String, unread: Boolean, open: (() -> Unit)?): View = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        background = if (open == null) kit.round(look.card, 14f) else kit.ripple(look.card, 14f)
        setPadding(kit.dp(16), kit.dp(14), kit.dp(16), kit.dp(14))
        minimumHeight = kit.dp(64)
        val words = column()
        words.addView(text(title, 16f, look.ink, MEDIUM).apply { maxLines = 2; ellipsize = TextUtils.TruncateAt.END })
        words.addView(text(line, 14f, if (unread) look.ink else look.muted, if (unread) MEDIUM else null).apply { setPadding(0, kit.dp(3), 0, 0) })
        addView(words, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        if (unread) addView(View(context).apply { background = kit.round(look.mark, 5f) }, LinearLayout.LayoutParams(kit.dp(10), kit.dp(10)).apply { marginStart = kit.dp(12) })
        if (open != null) setOnClickListener { open() }
    }

    // ── the form ────────────────────────────────────────────────────

    private fun drawForm() {
        page.addView(header(if (startedOnForm) "close" else "back", words["shareFeedback"]))
        val body = column(16, 8)
        val typing = mic == Mic.OFF && !busy
        val chip = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            background = kit.ripple(look.card, 12f)
            setPadding(kit.dp(14), 0, kit.dp(10), 0)
            addView(text(words["type_" + type.wire], 15f, look.ink, MEDIUM))
            addView(icon("down", look.muted), LinearLayout.LayoutParams(kit.dp(20), kit.dp(20)).apply { marginStart = kit.dp(4) })
            contentDescription = "${words["type"]}: ${words["type_" + type.wire]}"
            isEnabled = typing
            setOnClickListener { v ->
                openMenu(v, FeedbackType.entries.map { t -> Choice(words["type_" + t.wire], null, t == type) { type = t; draw() } })
            }
        }
        body.addView(chip, LinearLayout.LayoutParams(WRAP_CONTENT, kit.dp(48)))
        body.addView(field(words["title"], titleText, 300, 18f, single = true) { titleText = it; if (it.isNotBlank() && voice == null) { formNote = null; noteView?.visibility = View.GONE } }.apply { isEnabled = typing }, rowParams(0).apply { topMargin = kit.dp(10) })
        body.addView(View(this).apply { setBackgroundColor(look.line) }, LinearLayout.LayoutParams(MATCH_PARENT, kit.dp(1)))
        body.addView(field(words["details"], detailsText, 20_000, 16f, single = false) { detailsText = it }.apply { minLines = 5; isEnabled = typing }, rowParams(8))
        if (pictures.isNotEmpty() || voice != null) body.addView(attachments(pictures, voice))
        noteView = formNote?.let { text(it, 14f, look.alert).apply { setPadding(0, kit.dp(8), 0, 0); announce(this) } }
        noteView?.let(body::addView)
        page.addView(scroll(body), LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        page.addView(formBar())
    }

    private fun formBar(): View = bar().apply {
        when (mic) {
            Mic.RECORDING -> {
                addView(View(context).apply { background = kit.round(look.alert, 6f) }, LinearLayout.LayoutParams(kit.dp(12), kit.dp(12)).apply { marginStart = kit.dp(8) })
                val time = text(clock(0), 17f, look.ink, MEDIUM)
                time.setPadding(kit.dp(10), 0, 0, 0)
                addView(time, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(button(words["stop"]) { stopRecording() }, LinearLayout.LayoutParams(WRAP_CONTENT, kit.dp(48)))
                tick(time)
            }
            Mic.WORKING -> {
                addView(spinner(), LinearLayout.LayoutParams(kit.dp(28), kit.dp(28)).apply { marginStart = kit.dp(4) })
                addView(text(words["voiceWorking"], 15f, look.ink).apply { setPadding(kit.dp(10), 0, kit.dp(8), 0); announce(this) }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(quiet(words["cancel"]) { cancelVoice() }, LinearLayout.LayoutParams(WRAP_CONTENT, kit.dp(48)))
            }
            Mic.OFF -> {
                addView(tool("photo", words["addPhoto"], !busy) { v -> addPicture(v, pictures) })
                if (canRecord() && voice == null) addView(tool("mic", words["voiceNote"], !busy) { record() })
                addView(View(context), LinearLayout.LayoutParams(0, 1, 1f))
                addView(button(words[if (busy) "sending" else "send"]) { send() }.apply { isEnabled = !busy; alpha = if (busy) 0.6f else 1f }, LinearLayout.LayoutParams(WRAP_CONTENT, kit.dp(48)))
            }
        }
    }

    private fun send() {
        val title = titleText.trim()
        val rec = voice
        if (title.isEmpty() && rec == null) { formNote = words["errNoTitle"]; return draw() }
        formNote = null
        busy = true
        hideKeyboard()
        draw()
        val files = pictures.map { FileInput(it) }
        val body = detailsText.trim().ifEmpty { null }
        // Nobody wrote anything: Crumb reads the type from the recording too.
        val typed = title.isNotEmpty() || body != null
        background({
            val c = need()
            val ref = if (rec != null) c.submitVoice(rec, type = if (typed) type else null, title = title, body = body, files = files)
            else c.submit(type, title, body, files)
            c.state(ref)
        }, { busy = false; formNote = words.error(it); draw() }) { state ->
            busy = false
            if (state is SubmitState.Refused) { formNote = words.error(CrumbException(state.code)); return@background draw() }
            (pictures + listOfNotNull(rec)).forEach { it.delete() }
            pictures.clear(); voice = null; titleText = ""; detailsText = ""; type = FeedbackType.IDEA
            startedOnForm = false
            show(Home)
            notice = words[if (state == SubmitState.Sent) "feedbackSent" else "savedOffline"]
            draw()
        }
    }

    // ── voice note: record, let Crumb fill in the form, the customer checks and sends ──

    // The app has to list RECORD_AUDIO in its own manifest, and the workspace must read recordings.
    private fun canRecord(): Boolean {
        if (!CrumbUi.prefs(this).getBoolean("voice", false)) return false
        val info = runCatching { packageManager.getPackageInfo(packageName, PackageManager.GET_PERMISSIONS) }.getOrNull()
        return info?.requestedPermissions?.contains(Manifest.permission.RECORD_AUDIO) == true
    }

    private fun record() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), ASK_MIC)
        }
        hideKeyboard()
        val file = File(CrumbUi.filesDir(this), "${UUID.randomUUID()}.m4a")
        @Suppress("DEPRECATION")
        val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else MediaRecorder()
        val ok = runCatching {
            r.setAudioSource(MediaRecorder.AudioSource.MIC)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioChannels(1)
            r.setAudioSamplingRate(44_100)
            r.setAudioEncodingBitRate(48_000)
            r.setMaxDuration(Crumb.MAX_VOICE_MS.toInt())
            r.setOutputFile(file.path)
            r.setOnInfoListener { _, what, _ -> if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) stopRecording() }
            r.prepare()
            r.start()
        }.isSuccess
        if (!ok) { r.release(); file.delete(); formNote = words["errServer"]; return draw() }
        recorder = r
        voice = file
        recordStart = SystemClock.elapsedRealtime()
        formNote = null
        mic = Mic.RECORDING
        draw()
    }

    private fun stopRecording() {
        val r = recorder ?: return
        recorder = null
        voiceMs = SystemClock.elapsedRealtime() - recordStart
        // stop() throws when nothing was recorded.
        val ok = runCatching { r.stop() }.isSuccess
        r.release()
        val file = voice
        if (!ok || file == null || voiceMs < 700) { file?.delete(); voice = null; mic = Mic.OFF; return draw() }
        mic = Mic.WORKING
        draw()
        val mine = ++draftNumber
        background({ need().voiceDraft(file) }, { e ->
            if (mine != draftNumber) return@background
            mic = Mic.OFF
            // The recording stays attached and can go as it is.
            formNote = if ((e as? CrumbException)?.code == "not_identified") words.error(e) else null
            notice = null
            if (formNote == null) formNote = words["voiceKept"]
            draw()
        }) { d ->
            if (mine != draftNumber) return@background
            mic = Mic.OFF
            d.type?.let { type = it }
            // What the customer already typed stays.
            if (titleText.isBlank()) titleText = d.title
            detailsText = listOf(detailsText.trim(), d.body.trim()).filter { it.isNotEmpty() }.joinToString("\n\n")
            draw()
        }
    }

    private fun cancelVoice() {
        draftNumber++
        recorder?.let { r -> runCatching { r.stop() }; r.release() }
        recorder = null
        voice?.delete()
        voice = null
        mic = Mic.OFF
        draw()
    }

    private fun tick(label: TextView) {
        if (mic != Mic.RECORDING) return
        label.text = clock(SystemClock.elapsedRealtime() - recordStart)
        label.postDelayed({ if (label.isAttachedToWindow || label.parent != null) tick(label) }, 250)
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        if (code != ASK_MIC) return
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) record()
        else { formNote = words["micDenied"]; draw() }
    }

    // ── pictures ────────────────────────────────────────────────────

    private var pickingFor: MutableList<File>? = null

    private fun addPicture(anchor: View, into: MutableList<File>) {
        if (into.size >= Crumb.MAX_FILES) return
        val shot = CrumbUi.shot
        if (shot == null || into !== pictures) return pick(into)
        openMenu(anchor, listOf(
            Choice(words["thisScreen"], shot, false) {
                background({ save(shot) }) { f -> CrumbUi.shot = null; into += f; draw() }
            },
            Choice(words["photoLibrary"], null, false) { pick(into) },
        ), above = true)
    }

    private fun pick(into: MutableList<File>) {
        pickingFor = into
        val left = Crumb.MAX_FILES - into.size
        // The system's own picker: the app needs no permission to read photos.
        val photos = Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*").apply { if (left > 1) putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, left) }
        val files = Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, left > 1)
        for (i in if (Build.VERSION.SDK_INT >= 33) listOf(photos, files) else listOf(files)) {
            if (runCatching { startActivityForResult(i, PICK) }.isSuccess) return
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        if (code != PICK || result != RESULT_OK || data == null) return
        val into = pickingFor ?: if (screen == Form) pictures else replyPictures
        val clip = data.clipData
        val uris = if (clip != null) (0 until clip.itemCount).map { clip.getItemAt(it).uri } else listOfNotNull(data.data)
        background({ uris.take(Crumb.MAX_FILES - into.size).mapNotNull { u -> runCatching { shrink(u) }.getOrNull() } }) { into += it; draw() }
    }

    // At most 2000 px on the long side, upright, as a JPEG: well under Crumb's 10 MB.
    private fun shrink(uri: Uri): File {
        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        contentResolver.openInputStream(uri).use { BitmapFactory.decodeStream(it, null, size) }
        val long = maxOf(size.outWidth, size.outHeight)
        val o = BitmapFactory.Options().apply { inSampleSize = 1; while (long / (inSampleSize * 2) >= 2000) inSampleSize *= 2 }
        val raw = contentResolver.openInputStream(uri).use { BitmapFactory.decodeStream(it, null, o) } ?: error("unreadable")
        val turn = runCatching {
            contentResolver.openInputStream(uri)!!.use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1) }
        }.getOrDefault(1)
        val m = Matrix().apply {
            val s = minOf(1f, 2000f / maxOf(raw.width, raw.height))
            postScale(s, s)
            postRotate(when (turn) { 3 -> 180f; 6 -> 90f; 8 -> 270f; else -> 0f })
        }
        return save(Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, true))
    }

    private fun save(b: Bitmap): File = File(CrumbUi.filesDir(this), "${UUID.randomUUID()}.jpg").apply {
        outputStream().use { b.compress(Bitmap.CompressFormat.JPEG, 85, it) }
    }

    private fun attachments(files: MutableList<File>, rec: File?): View {
        val line = LinearLayout(this)
        if (rec != null) line.addView(removable(LinearLayout(this).apply {
            gravity = Gravity.CENTER
            background = kit.round(look.card, 12f)
            setPadding(kit.dp(12), 0, kit.dp(16), 0)
            addView(icon("mic", look.ink), LinearLayout.LayoutParams(kit.dp(22), kit.dp(22)))
            addView(text(if (mic == Mic.RECORDING) words["voiceNote"] else clock(voiceMs), 15f, look.ink, MEDIUM).apply { setPadding(kit.dp(6), 0, 0, 0) })
        }, WRAP_CONTENT, words["voiceNote"], mic == Mic.OFF && !busy) { rec.delete(); voice = null; formNote = null; draw() })
        files.toList().forEachIndexed { i, f ->
            val pic = ImageView(this).apply {
                scaleType = ImageView.ScaleType.CENTER_CROP
                background = kit.round(look.card, 12f)
                clipToOutline = true
                // The outline shows a white picture on a white form.
                foreground = kit.round(0, 12f, look.line)
                setImageBitmap(BitmapFactory.decodeFile(f.path, BitmapFactory.Options().apply { inSampleSize = 4 }))
            }
            line.addView(removable(pic, kit.dp(72), "${words["photoLibrary"]} ${i + 1}", !busy) { files.remove(f); f.delete(); draw() })
        }
        return HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(line); setPadding(0, kit.dp(12), 0, 0) }
    }

    private fun removable(v: View, width: Int, name: String, on: Boolean, remove: () -> Unit) = FrameLayout(this).apply {
        addView(v, FrameLayout.LayoutParams(width, kit.dp(72)).apply { topMargin = kit.dp(14); marginEnd = kit.dp(14) })
        // A 48 dp target around a small cross on the corner.
        if (on) addView(FrameLayout(context).apply {
            addView(icon("close", look.ground).apply { background = kit.round(look.ink, 12f); setPadding(kit.dp(4), kit.dp(4), kit.dp(4), kit.dp(4)) },
                FrameLayout.LayoutParams(kit.dp(24), kit.dp(24), Gravity.CENTER))
            contentDescription = "${words["remove"]}: $name"
            setOnClickListener { remove() }
        }, FrameLayout.LayoutParams(kit.dp(48), kit.dp(48), Gravity.TOP or Gravity.END).apply { topMargin = kit.dp(-8); marginEnd = kit.dp(-8) })
    }

    // ── a conversation ──────────────────────────────────────────────

    private fun loadThread(id: String) = background({ need().thread(id) }, {
        problem = words.error(it)
        if ((screen as? Conversation)?.id == id) draw()
    }) {
        thread = it
        problem = null
        if ((screen as? Conversation)?.id == id) draw()
    }

    private fun drawConversation(id: String) {
        val t = thread
        val known = t?.title ?: requests?.firstOrNull { it.shortId == id }?.title
        page.addView(header(if (intent.hasExtra(CrumbUi.REQUEST)) "close" else "back", known.orEmpty()))
        val body = column(16, 8)
        if (t == null) {
            if (problem != null) body.addView(failure(problem!!) { problem = null; draw(); loadThread(id) })
            else body.addView(spinner(), LinearLayout.LayoutParams(MATCH_PARENT, kit.dp(120)))
            page.addView(scroll(body), LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
            return
        }
        body.addView(text(words["status_" + t.status], 14f, look.ink, MEDIUM).apply {
            background = kit.round(look.card, 14f)
            setPadding(kit.dp(12), kit.dp(5), kit.dp(12), kit.dp(5))
        }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        t.statusReason?.let { body.addView(text(it, 15f, look.muted).apply { setPadding(0, kit.dp(8), 0, 0) }) }
        if (t.messages.isEmpty()) body.addView(text(words["noMessages"], 15f, look.muted).apply { setPadding(0, kit.dp(20), 0, 0) })
        t.messages.forEach { body.addView(message(it)) }
        val s = scroll(body)
        page.addView(s, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        s.post { s.scrollTo(0, body.height) }

        if (replyPictures.isNotEmpty()) page.addView(column(16, 0).apply { addView(attachments(replyPictures, null)) })
        problem?.let { page.addView(text(it, 14f, look.alert).apply { setPadding(kit.dp(16), kit.dp(4), kit.dp(16), 0); announce(this) }) }
        page.addView(bar().apply {
            gravity = Gravity.BOTTOM
            addView(tool("photo", words["addPhoto"], !busy) { v -> addPicture(v, replyPictures) })
            val box = field(words["replyHint"], replyText, 20_000, 16f, single = false) { replyText = it }.apply {
                background = kit.round(look.card, 22f)
                setPadding(kit.dp(16), kit.dp(11), kit.dp(16), kit.dp(11))
                maxLines = 5
                isEnabled = !busy
            }
            addView(box, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = kit.dp(4); marginEnd = kit.dp(8) })
            addView(FrameLayout(context).apply {
                background = kit.ripple(look.fill, 24f)
                addView(if (busy) spinner(look.onFill) else icon("send", look.onFill), FrameLayout.LayoutParams(kit.dp(24), kit.dp(24), Gravity.CENTER))
                contentDescription = words["send"]
                isEnabled = !busy
                setOnClickListener { reply(id) }
            }, LinearLayout.LayoutParams(kit.dp(48), kit.dp(48)))
        })
    }

    private fun message(m: ThreadMessage): View = column().apply {
        val side = if (m.fromTeam) Gravity.START else Gravity.END
        gravity = side
        setPadding(if (m.fromTeam) 0 else kit.dp(40), kit.dp(16), if (m.fromTeam) kit.dp(40) else 0, 0)
        val who = if (m.fromTeam) "${m.author} · ${ago(m.createdAt)}" else ago(m.createdAt)
        addView(text(who, 13f, look.muted).apply { setPadding(kit.dp(4), 0, kit.dp(4), kit.dp(4)) }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        if (m.body.isNotBlank()) addView(text(m.body, 16f, if (m.fromTeam) look.ink else look.onFill).apply {
            background = kit.round(if (m.fromTeam) look.card else look.fill, 18f)
            setPadding(kit.dp(14), kit.dp(10), kit.dp(14), kit.dp(10))
            setTextIsSelectable(true)
        }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        m.files.forEach { f ->
            val open = View.OnClickListener { runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(f.url))) } }
            val v: View = if (f.mime.startsWith("image/")) ImageView(context).apply {
                scaleType = ImageView.ScaleType.CENTER_CROP
                background = kit.round(look.card, 14f)
                clipToOutline = true
                // The outline shows a white picture on a white form.
                foreground = kit.round(0, 12f, look.line)
                contentDescription = f.name
                loadInto(this, f.url)
            } else LinearLayout(context).apply {
                gravity = Gravity.CENTER_VERTICAL
                background = kit.ripple(look.card, 14f)
                setPadding(kit.dp(12), 0, kit.dp(14), 0)
                val audio = f.mime.startsWith("audio/")
                addView(icon(if (audio) "mic" else "file", look.ink), LinearLayout.LayoutParams(kit.dp(22), kit.dp(22)))
                addView(text(if (audio) words["voiceNote"] else f.name, 15f, look.ink, MEDIUM).apply { setPadding(kit.dp(8), 0, 0, 0); maxLines = 1; ellipsize = TextUtils.TruncateAt.MIDDLE })
            }
            v.setOnClickListener(open)
            val image = v is ImageView
            addView(v, LinearLayout.LayoutParams(if (image) kit.dp(180) else WRAP_CONTENT, kit.dp(if (image) 180 else 48)).apply { topMargin = kit.dp(6) })
        }
    }

    private fun loadInto(v: ImageView, url: String) = background({
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 15_000
            c.readTimeout = 15_000
            val bytes = c.inputStream.use { it.readBytes() }
            val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
            o.inSampleSize = 1
            while (minOf(o.outWidth, o.outHeight) / (o.inSampleSize * 2) >= kit.dp(180)) o.inSampleSize *= 2
            o.inJustDecodeBounds = false
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
        } finally {
            c.disconnect()
        }
    }, {}) { v.setImageBitmap(it) }

    private fun reply(id: String) {
        val text = replyText.trim()
        if (text.isEmpty() && replyPictures.isEmpty()) return
        busy = true
        problem = null
        draw()
        val files = replyPictures.map { FileInput(it) }
        background({
            need().reply(id, text, files)
            // The reply is in. A failed reload must not look like a failed reply.
            runCatching { need().thread(id) }.getOrNull()
        }, { busy = false; problem = words.error(it); draw() }) { t ->
            busy = false
            replyText = ""
            replyPictures.forEach { it.delete() }
            replyPictures.clear()
            if ((screen as? Conversation)?.id == id) { if (t != null) thread = t; draw() }
        }
    }

    // ── a small menu of our own ─────────────────────────────────────

    private class Choice(val label: String, val picture: Bitmap?, val on: Boolean, val pick: () -> Unit)

    private fun openMenu(anchor: View, choices: List<Choice>, above: Boolean = false) {
        closeMenu()
        hideKeyboard()
        val box = column().apply {
            background = kit.round(look.ground, 14f, look.line)
            elevation = kit.dp(10).toFloat()
            setPadding(kit.dp(6), kit.dp(6), kit.dp(6), kit.dp(6))
            choices.forEach { ch ->
                addView(LinearLayout(context).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    background = kit.ripple(if (ch.on) look.card else look.ground, 10f)
                    setPadding(kit.dp(12), 0, kit.dp(12), 0)
                    ch.picture?.let { p ->
                        addView(ImageView(context).apply { setImageBitmap(p); scaleType = ImageView.ScaleType.CENTER_CROP; background = kit.round(look.card, 5f); clipToOutline = true },
                            LinearLayout.LayoutParams(kit.dp(24), kit.dp(40)).apply { marginEnd = kit.dp(12) })
                    }
                    addView(text(ch.label, 16f, look.ink, if (ch.on) MEDIUM else null), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                    if (ch.on) addView(icon("check", look.ink), LinearLayout.LayoutParams(kit.dp(20), kit.dp(20)))
                    isSelected = ch.on
                    setOnClickListener { closeMenu(); ch.pick() }
                }, LinearLayout.LayoutParams(MATCH_PARENT, kit.dp(52)))
            }
        }
        val a = IntArray(2)
        val r = IntArray(2)
        anchor.getLocationInWindow(a)
        root.getLocationInWindow(r)
        val height = kit.dp(12 + 52 * choices.size)
        val y = a[1] - r[1] - root.paddingTop
        val layer = FrameLayout(this)
        // Anywhere else closes it.
        layer.setOnClickListener { closeMenu() }
        layer.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layer.addView(box, FrameLayout.LayoutParams(kit.dp(220), WRAP_CONTENT, Gravity.TOP or Gravity.START).apply {
            marginStart = kit.dp(16)
            topMargin = maxOf(0, if (above) y - height - kit.dp(6) else y + anchor.height + kit.dp(6))
        })
        root.addView(layer, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        menu = layer
    }

    private fun closeMenu() {
        menu?.let { root.removeView(it) }
        menu = null
    }

    // ── parts ───────────────────────────────────────────────────────

    private fun header(kind: String, title: String): View = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = kit.dp(56)
        setPadding(kit.dp(4), 0, kit.dp(16), 0)
        addView(tool(kind, words[kind], true) { goBack() })
        addView(text(title, 18f, look.ink, MEDIUM).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
        }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = kit.dp(4) })
    }

    private fun bar() = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        setPadding(kit.dp(8), kit.dp(8), kit.dp(12), kit.dp(8))
    }

    private fun tool(kind: String, name: String, on: Boolean, tap: (View) -> Unit) = FrameLayout(this).apply {
        background = kit.ripple(look.ground, 24f)
        addView(icon(kind, look.ink), FrameLayout.LayoutParams(kit.dp(24), kit.dp(24), Gravity.CENTER))
        contentDescription = name
        isEnabled = on
        alpha = if (on) 1f else 0.4f
        layoutParams = LinearLayout.LayoutParams(kit.dp(48), kit.dp(48))
        setOnClickListener(tap)
    }

    private fun button(label: String, tap: () -> Unit) = text(label, 16f, look.onFill, MEDIUM).apply {
        gravity = Gravity.CENTER
        background = kit.ripple(look.fill, 14f)
        setPadding(kit.dp(22), 0, kit.dp(22), 0)
        accessibilityDelegate = asButton
        setOnClickListener { tap() }
    }

    private fun quiet(label: String, tap: () -> Unit) = text(label, 16f, look.ink, MEDIUM).apply {
        gravity = Gravity.CENTER
        background = kit.ripple(look.ground, 14f)
        setPadding(kit.dp(14), 0, kit.dp(14), 0)
        accessibilityDelegate = asButton
        setOnClickListener { tap() }
    }

    private val asButton = object : View.AccessibilityDelegate() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = "android.widget.Button"
        }
    }

    private fun banner(s: String) = text(s, 15f, look.ink, MEDIUM).apply {
        background = kit.round(look.ground, 14f, look.line)
        setPadding(kit.dp(16), kit.dp(14), kit.dp(16), kit.dp(14))
        announce(this)
    }

    private fun failure(s: String, again: () -> Unit) = column().apply {
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(0, kit.dp(48), 0, 0)
        addView(text(s, 16f, look.muted).apply { gravity = Gravity.CENTER; announce(this) })
        addView(quiet(words["tryAgain"], again), LinearLayout.LayoutParams(WRAP_CONTENT, kit.dp(48)).apply { topMargin = kit.dp(8) })
    }

    private fun field(hint: String, value: String, max: Int, size: Float, single: Boolean, changed: (String) -> Unit) = EditText(this).apply {
        setText(value)
        this.hint = hint
        setTextColor(look.ink)
        setHintTextColor(look.muted)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        background = null
        gravity = Gravity.TOP or Gravity.START
        setPadding(0, kit.dp(12), 0, kit.dp(12))
        filters = arrayOf(android.text.InputFilter.LengthFilter(max))
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_AUTO_CORRECT or
            if (single) 0 else InputType.TYPE_TEXT_FLAG_MULTI_LINE
        if (single) maxLines = 1
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(s: Editable) = changed(s.toString())
        })
    }

    private fun text(s: String, size: Float, color: Int, face: Typeface? = null) = TextView(this).apply {
        text = s
        setTextColor(color)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        face?.let { typeface = it }
    }

    private fun icon(kind: String, color: Int) = ImageView(this).apply { setImageDrawable(Icon(kind, color, resources.displayMetrics.density)) }

    private fun spinner(color: Int = look.muted) = ProgressBar(this).apply {
        indeterminateTintList = android.content.res.ColorStateList.valueOf(color)
        setPadding(0, 0, 0, 0)
    }

    private fun column(side: Int = 0, top: Int = 0) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(kit.dp(side), kit.dp(top), kit.dp(side), kit.dp(top))
    }

    private fun scroll(v: View) = ScrollView(this).apply { isFillViewport = true; addView(v, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) }

    private fun rowParams(bottom: Int) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = kit.dp(bottom) }

    private fun announce(v: View) { v.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }

    private fun clock(ms: Long) = "%d:%02d".format(ms / 60_000, ms / 1000 % 60)

    private fun ago(iso: String): String {
        val at = Crumb.millis(iso) ?: return ""
        return DateUtils.getRelativeTimeSpanString(at, maxOf(at, System.currentTimeMillis()), DateUtils.MINUTE_IN_MILLIS, DateUtils.FORMAT_ABBREV_MONTH).toString()
    }

    private fun hideKeyboard() {
        val v = currentFocus ?: return
        (getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(v.windowToken, 0)
        v.clearFocus()
    }

    private fun need() = crumb ?: throw CrumbException("not_identified")

    /** Runs `work` off the main thread and hands its result back on it, unless the screens closed. */
    private fun <T> background(work: () -> T, failed: (Throwable) -> Unit = {}, done: (T) -> Unit) {
        runCatching {
            pool.execute {
                val r = runCatching(work)
                runOnUiThread { if (!isDestroyed) r.fold(done, failed) }
            }
        }
    }

    private companion object {
        const val PICK = 7101
        const val ASK_MIC = 7102
    }
}
