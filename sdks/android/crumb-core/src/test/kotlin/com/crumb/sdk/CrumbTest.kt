package com.crumb.sdk

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.concurrent.atomic.AtomicLong
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class FakeTransport(val respond: (url: String, headers: Map<String, String>, body: String?, n: Int) -> HttpResponse) : Transport {
    val calls = mutableListOf<Triple<String, Map<String, String>, String?>>()
    val uploads = mutableListOf<Pair<String, ByteArray>>()
    override fun delete(url: String, headers: Map<String, String>, body: String): HttpResponse {
        calls += Triple("DELETE $url", headers, body); return respond(url, headers, body, calls.size)
    }
    override fun upload(url: String, headers: Map<String, String>, fields: Map<String, String>, fileName: String, mime: String, bytes: ByteArray): HttpResponse {
        calls += Triple(url, headers, null); uploads += "$fileName|$mime" to bytes
        return respond(url, headers, null, calls.size)
    }
    override fun post(url: String, headers: Map<String, String>, body: String): HttpResponse {
        calls += Triple(url, headers, body); return respond(url, headers, body, calls.size)
    }
    override fun get(url: String, headers: Map<String, String>): HttpResponse {
        calls += Triple(url, headers, null); return respond(url, headers, null, calls.size)
    }
}

private fun body(s: String?) = Json.parseToJsonElement(s!!).jsonObject

class CrumbTest {
    @Test
    fun keepsReportOfflineAndResendsSameRef() {
        val t = AtomicLong(1_766_300_400_000) // 2025-12-21T07:00:00Z, any fixed time
        val tr = FakeTransport { _, _, _, n -> if (n == 1) throw java.io.IOException("offline") else HttpResponse(201, """{"short_id":"FB-7"}""") }
        val store = MemoryStore()
        val c = Crumb("https://c.test/", store, DeviceContext(platform = "android", os = "Android 16", device = "Pixel 9", appVersion = "3.1.0"), transport = tr, clock = t::get)
        val sent = mutableListOf<String>()
        c.onSent = { _, id -> sent += id }
        c.identify(Identity.Token { "tok" })
        val ref = c.submit(FeedbackType.BUG, "  Order screen freezes ")
        assertEquals(1, c.drain())
        assertTrue(store.data!!.contains("\"tries\":1"))

        // Not due yet: nothing sent.
        assertEquals(1, c.drain())
        assertEquals(1, tr.calls.size)
        // Network back.
        assertEquals(0, c.drain(force = true))
        assertEquals(listOf("FB-7"), sent)
        val a = body(tr.calls[0].third); val b = body(tr.calls[1].third)
        assertEquals(ref, a["client_ref"]!!.jsonPrimitive.content)
        assertEquals(ref, b["client_ref"]!!.jsonPrimitive.content)
        assertEquals("Order screen freezes", b["title"]!!.jsonPrimitive.content)
        val ctx = b["context"]!!.jsonObject
        assertEquals("Android 16", ctx["os"]!!.jsonPrimitive.content)
        assertEquals("Pixel 9", ctx["device"]!!.jsonPrimitive.content)
        assertEquals("2025-12-21T07:00:00.000Z", ctx["written_at"]!!.jsonPrimitive.content)
        assertEquals("Bearer tok", tr.calls[1].second["Authorization"])
        assertEquals("https://c.test/api/v1/items", tr.calls[1].first)
        c.shutdown()
    }

    @Test
    fun refreshesTokenOnceOn401() {
        val tokens = ArrayDeque(listOf("old", "new"))
        val tr = FakeTransport { _, h, _, _ ->
            if (h["Authorization"] == "Bearer old") HttpResponse(401, """{"error":"token_expired"}""") else HttpResponse(201, """{"short_id":"FB-1"}""")
        }
        val c = Crumb("https://c.test", MemoryStore(), transport = tr)
        c.identify(Identity.Token { tokens.removeFirst() })
        c.submit(FeedbackType.IDEA, "Dark mode")
        assertEquals(0, c.drain())
        assertEquals(2, tr.calls.size)
        c.shutdown()
    }

    @Test
    fun dropsWhatCanNeverBeAcceptedAndKeepsGoing() {
        val tr = FakeTransport { _, _, _, n -> if (n == 1) HttpResponse(403, """{"error":"submitter_blocked"}""") else HttpResponse(201, "{}") }
        val dropped = mutableListOf<String>()
        val c = Crumb("https://c.test", MemoryStore(), transport = tr)
        c.onDropped = { _, e -> dropped += e }
        c.submit(FeedbackType.BUG, "one")
        c.submit(FeedbackType.BUG, "two")
        c.identify(Identity.Token { "t" })
        assertEquals(0, c.drain())
        assertEquals(listOf("submitter_blocked"), dropped)
        assertEquals(listOf("one", "two"), tr.calls.map { body(it.third)["title"]!!.jsonPrimitive.content })
        c.shutdown()
    }

    @Test
    fun survivesRestartAndCapsQueue() {
        val store = MemoryStore()
        val off = FakeTransport { _, _, _, _ -> throw java.io.IOException("offline") }
        val a = Crumb("https://c.test", store, workspace = "southbeam", transport = off)
        a.identify(Identity.Email("maya@acme.test", company = "Acme"))
        repeat(Crumb.MAX_QUEUE + 3) { a.submit(FeedbackType.IDEA, "t$it") }
        assertEquals(Crumb.MAX_QUEUE, a.drain())
        val first = body(off.calls[0].third)
        assertEquals("southbeam", first["workspace_slug"]!!.jsonPrimitive.content)
        assertEquals("maya@acme.test", first["account_user_email"]!!.jsonPrimitive.content)
        a.shutdown()

        val on = FakeTransport { _, _, _, _ -> HttpResponse(201, "{}") }
        val b = Crumb("https://c.test", store, workspace = "southbeam", transport = on)
        b.identify(Identity.Email("maya@acme.test"))
        assertEquals(0, b.drain(force = true))
        assertEquals("t3", body(on.calls[0].third)["title"]!!.jsonPrimitive.content)
        b.shutdown()
    }

    @Test
    fun backoffDoublesToThirtyMinutes() {
        assertEquals(listOf(5_000L, 10_000L, 20_000L, 1_800_000L), listOf(1, 2, 3, 20).map(Crumb::backoff))
    }

    @Test
    fun sendsReactionToReactions() {
        val tr = FakeTransport { _, _, _, _ -> HttpResponse(201, """{"id":"sig"}""") }
        val c = Crumb("https://c.test", MemoryStore(), transport = tr)
        c.identify(Identity.Token { "t" })
        c.react(" Checkout ", up = false, comment = "Too many steps")
        assertEquals(0, c.drain())
        assertEquals("https://c.test/api/v1/reactions", tr.calls[0].first)
        val b = body(tr.calls[0].third)
        assertEquals("Checkout", b["target"]!!.jsonPrimitive.content)
        assertEquals("down", b["reaction"]!!.jsonPrimitive.content)
        assertEquals("Too many steps", b["comment"]!!.jsonPrimitive.content)
        c.shutdown()
    }

    @Test
    fun uploadsVoiceOnceThenFilesItAndCleansUp() {
        val dir = kotlin.io.path.createTempDirectory("crumb-voice").toFile()
        val rec = java.io.File.createTempFile("rec", ".m4a").apply { writeBytes(byteArrayOf(1, 2, 3)) }
        var filed = 0
        val tr = FakeTransport { url, _, _, _ ->
            if (url.endsWith("/uploads")) HttpResponse(201, """{"id":"11111111-2222-4333-8444-555555555555"}""")
            else if (++filed == 1) HttpResponse(502, "") else HttpResponse(201, """{"short_id":"FB-9"}""")
        }
        val c = Crumb("https://c.test", MemoryStore(), transport = tr, voiceDir = dir)
        c.identify(Identity.Token { "t" })
        c.submitVoice(rec)
        rec.delete() // the app may drop its own file at once
        assertEquals(1, c.drain())
        assertEquals(0, c.drain(force = true))
        assertEquals(listOf("/uploads", "/items", "/items"), tr.calls.map { it.first.substringAfter("/api/v1") })
        assertEquals("voice-note.m4a|audio/mp4", tr.uploads.single().first)
        val b = body(tr.calls[2].third)
        assertEquals("true", b["voice"]!!.jsonPrimitive.content)
        assertEquals("Voice note", b["title"]!!.jsonPrimitive.content)
        assertTrue(b["attachment_ids"].toString().contains("11111111-2222-4333-8444-555555555555"))
        assertEquals(0, dir.listFiles()!!.size) // its copy is gone once sent
        c.shutdown()
    }

    private fun jwt(sub: String) =
        "h." + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString("""{"sub":"$sub"}""".toByteArray()) + ".s"
    private fun temp() = java.io.File.createTempFile("pic", ".jpg").apply { writeBytes(byteArrayOf(1, 2, 3)) }

    @Test
    fun uploadsPicturesAndKeepsTheWordsWhenOneIsRefused() {
        val dir = kotlin.io.path.createTempDirectory("crumb-files").toFile()
        var filed = 0
        val tr = FakeTransport { url, _, _, n ->
            if (url.endsWith("/uploads")) { if (n == 1) HttpResponse(413, """{"error":"file_too_large"}""") else HttpResponse(201, """{"id":"att-2"}""") }
            else if (++filed == 1) HttpResponse(503, "") else HttpResponse(201, "{}")
        }
        val store = MemoryStore()
        val c = Crumb("https://c.test", store, transport = tr, voiceDir = dir)
        c.identify(Identity.Token { "t" })
        val pic = temp()
        c.submit(FeedbackType.BUG, "x", files = listOf(FileInput(pic), FileInput(pic, "image/png")))
        pic.delete()
        assertEquals(1, c.drain())
        c.shutdown()
        // A restart in between: the saved upload id is used, not a second upload.
        val d = Crumb("https://c.test", store, transport = tr, voiceDir = dir)
        d.identify(Identity.Token { "t" })
        assertEquals(0, d.drain(force = true))
        assertEquals(listOf("uploads", "uploads", "items", "items"), tr.calls.map { it.first.substringAfterLast("/") })
        assertEquals("""["att-2"]""", body(tr.calls[3].third)["attachment_ids"].toString())
        assertEquals(0, dir.listFiles()!!.size)
        d.shutdown()
    }

    @Test
    fun voiceWithoutTypeFallsBackToIdea() {
        val tr = FakeTransport { url, _, b, _ ->
            if (url.endsWith("/uploads")) HttpResponse(201, """{"id":"a"}""")
            else if (body(b)["type"] == null) HttpResponse(400, """{"error":"invalid_type"}""") else HttpResponse(201, "{}")
        }
        val c = Crumb("https://c.test", MemoryStore(), transport = tr)
        c.identify(Identity.Token { "t" })
        c.submitVoice(temp())
        assertEquals(0, c.drain())
        assertEquals("idea", body(tr.calls[2].third)["type"]!!.jsonPrimitive.content)
        c.shutdown()
    }

    @Test
    fun neverSendsOnePersonsReportAsTheNext() {
        val tr = FakeTransport { _, _, _, n -> if (n == 1) throw java.io.IOException("offline") else HttpResponse(201, "{}") }
        val c = Crumb("https://c.test", MemoryStore(), transport = tr)
        c.identify(Identity.Token { jwt("ana@a.test") }, user = "ana@a.test")
        c.submit(FeedbackType.BUG, "from Ana")
        c.drain()
        c.identify(Identity.Token { jwt("bo@b.test") })
        assertEquals(1, c.drain(force = true))
        assertEquals(1, tr.calls.size)
        assertTrue(c.waiting().isEmpty())
        c.identify(Identity.Token { jwt("ana@a.test") })
        assertEquals(0, c.drain(force = true))
        assertEquals(2, tr.calls.size)
        c.shutdown()
    }

    @Test
    fun readsAThreadMarksItReadAndReplies() {
        val at = "2026-12-24T10:00:00.000Z"
        val tr = FakeTransport { url, _, b, _ ->
            when {
                url.endsWith("/items") -> HttpResponse(200, """{"items":[{"short_id":"FB-1","title":"x","status":"open","updated_at":"$at","last_vendor_reply_at":"$at"}]}""")
                b != null -> HttpResponse(201, """{"id":"r"}""")
                else -> HttpResponse(200, """{"item":{"short_id":"FB-1","title":"x","type":"bug","status":"open"},"workspace":{"name":"Acme"},"messages":[{"id":"m","kind":"vendor","author_name":"Lina","body":"Hi","created_at":"$at","attachments":[]}]}""")
            }
        }
        val c = Crumb("https://c.test", MemoryStore(), transport = tr)
        c.identify(Identity.Token { "t" })
        assertEquals(1, c.unreadCount())
        val t = c.thread("FB-1")
        assertEquals("Acme", t.team)
        assertTrue(t.messages.single().fromTeam)
        assertEquals(0, c.unreadCount())
        c.reply("FB-1", " Thanks ")
        assertEquals("Thanks", body(tr.calls.last().third)["body"]!!.jsonPrimitive.content)
        c.shutdown()
    }

    @Test
    fun turnsARecordingIntoADraftOrSaysWhy() {
        var status = 200
        val tr = FakeTransport { _, _, _, _ ->
            if (status == 200) HttpResponse(200, """{"type":null,"title":"Export fails","body":"It fails on big files."}""") else HttpResponse(422, """{"error":"no_speech"}""")
        }
        val c = Crumb("https://c.test", MemoryStore(), transport = tr)
        c.identify(Identity.Token { "t" })
        assertEquals(VoiceDraft(null, "Export fails", "It fails on big files."), c.voiceDraft(temp()))
        status = 422
        assertEquals("no_speech", runCatching { c.voiceDraft(temp()) }.exceptionOrNull().let { (it as CrumbException).code })
        assertEquals("https://c.test/api/v1/voice-drafts", tr.calls[0].first)
        c.shutdown()
    }

    @Test
    fun saysWhatBecameOfAReport() {
        val tr = FakeTransport { _, _, _, n -> if (n == 1) HttpResponse(403, """{"error":"submitter_blocked"}""") else if (n == 2) HttpResponse(201, "{}") else throw java.io.IOException() }
        val c = Crumb("https://c.test", MemoryStore(), transport = tr)
        c.identify(Identity.Token { "t" })
        assertEquals<SubmitState>(SubmitState.Refused("submitter_blocked"), c.state(c.submit(FeedbackType.BUG, "one")))
        assertEquals<SubmitState>(SubmitState.Sent, c.state(c.submit(FeedbackType.BUG, "two")))
        assertEquals<SubmitState>(SubmitState.Waiting, c.state(c.submit(FeedbackType.BUG, "three")))
        c.shutdown()
    }

    @Test
    fun registersThePhoneForPush() {
        val tr = FakeTransport { _, _, _, n -> if (n == 1) HttpResponse(401, "{}") else HttpResponse(200, """{"ok":true}""") }
        val c = Crumb("https://c.test", MemoryStore(), DeviceContext(platform = "android", locale = "fr-CA"), transport = tr)
        assertEquals("not_identified", runCatching { c.registerPush("fcm-1") }.exceptionOrNull().let { (it as CrumbException).code })
        c.identify(Identity.Token { "tok" })
        c.registerPush("fcm-1")
        assertEquals("""{"token":"fcm-1","platform":"android","locale":"fr-CA"}""", tr.calls[1].third)
        c.unregisterPush("fcm-1")
        assertEquals("DELETE https://c.test/api/v1/devices", tr.calls[2].first)
        c.shutdown()
    }

    @Test
    fun picksReadableColorsAndWords() {
        val green = 0xFF1D5540.toInt()
        assertEquals(green, Look.of("#2F5BFF", dark = false).fill) // never picked
        assertEquals(green, Look.of("nonsense", dark = false).fill)
        assertEquals(0xFFFFFFFF.toInt(), Look.of("#112233", dark = false).onFill)
        assertEquals(0xFF18211C.toInt(), Look.of("#FFD400", dark = false).onFill)
        assertEquals(Look.of("#fff", dark = false).ink, Look.of("#fff", dark = false).fill) // white on white
        assertEquals("pt", Words("pt-BR").tag)
        assertEquals("fr-CA", Words("fr_CA").tag)
        assertEquals("Send", Words("xx")["send"])
        assertTrue(CrumbStrings.table.values.all { it.keys == CrumbStrings.table.getValue("en").keys })
    }

    // Against a running Crumb (local dev server): CRUMB_TEST_URL + CRUMB_TEST_TOKEN.
    @Test
    fun liveRoundTrip() {
        val url = System.getenv("CRUMB_TEST_URL").orEmpty()
        val tok = System.getenv("CRUMB_TEST_TOKEN").orEmpty()
        if (url.isEmpty() || tok.isEmpty()) return
        val sent = mutableListOf<String>()
        val c = Crumb(url, MemoryStore(), DeviceContext("android", "Android 16", "Google Pixel 9", "3.1.0", "beta", "en-US"))
        c.onSent = { _, id -> sent += id }
        c.identify(Identity.Token { tok })
        c.submit(FeedbackType.BUG, "Kitchen display drops orders after reconnect", "Seen on the line during Friday dinner rush.")
        assertEquals(0, c.drain(force = true))
        assertEquals(1, sent.size)
        assertTrue(c.myRequests().any { it.shortId == sent[0] })
        c.react("Order screen", up = false, comment = "Tickets jump around when a new one lands")
        val voice = System.getenv("CRUMB_TEST_AUDIO").orEmpty()
        if (voice.isNotEmpty()) c.submitVoice(java.io.File(voice), "audio/mp4", FeedbackType.BUG)
        assertEquals(0, c.drain(force = true))
        println("LIVE sent $sent")
        c.shutdown()
    }
}
