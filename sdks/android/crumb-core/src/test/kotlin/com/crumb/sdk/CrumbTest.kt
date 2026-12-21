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
        assertEquals("2025-12-21T07:00:00Z", ctx["written_at"]!!.jsonPrimitive.content)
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
