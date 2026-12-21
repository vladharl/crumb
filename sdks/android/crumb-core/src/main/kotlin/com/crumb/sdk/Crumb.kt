package com.crumb.sdk

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

// Crumb for Android (and any JVM app): an offline queue in front of Crumb's
// public items API. Same rules as the iOS and React Native SDKs:
//  - submit() saves first, then sends. Nothing is lost while offline.
//  - Each report has a client_ref. Crumb answers a resend of the same ref
//    with the first item, so a retry never makes a duplicate.
//  - 2xx: done. 401: ask the app for a fresh token once, then wait.
//    408, 429, 5xx and network errors: wait (5 s doubling, at most 30 min).
//    Any other 4xx: the report can never be accepted, so it is dropped.
//  - At most 100 reports wait (the oldest goes first); a report older than
//    30 days is dropped.
// All work runs on one background thread. Callbacks run on that thread too.

enum class FeedbackType(val wire: String) { BUG("bug"), IDEA("idea"), QUESTION("question") }

sealed interface Identity {
    /** Recommended: your backend signs a widget token. Called on a background thread; may block. */
    fun interface Token : Identity { fun token(): String }

    /** Self-host only (Crumb Cloud refuses it): the app vouches for the email. */
    data class Email(val email: String, val name: String? = null, val company: String? = null) : Identity
}

data class DeviceContext(
    val platform: String? = null, // "android" | "ios"
    val os: String? = null, // "Android 16"
    val device: String? = null, // "Google Pixel 9"
    val appVersion: String? = null,
    val channel: String? = null, // "beta" | "production"
    val locale: String? = null,
)

data class MyRequest(val shortId: String, val title: String, val status: String, val turn: String?, val updatedAt: String)

interface QueueStore {
    fun load(): String?
    fun save(json: String)
}

class MemoryStore : QueueStore {
    @Volatile var data: String? = null
    override fun load() = data
    override fun save(json: String) { data = json }
}

class FileStore(private val file: java.io.File) : QueueStore {
    override fun load(): String? = if (file.exists()) file.readText() else null
    override fun save(json: String) {
        // Write then rename, so a crash mid-write never leaves half a queue.
        val tmp = java.io.File(file.parentFile, file.name + ".tmp")
        tmp.writeText(json)
        if (!tmp.renameTo(file)) { file.writeText(json); tmp.delete() }
    }
}

class Crumb(
    baseUrl: String,
    private val store: QueueStore,
    @Volatile var context: DeviceContext = DeviceContext(),
    private val workspace: String? = null,
    private val transport: Transport = HttpTransport(),
    private val clock: () -> Long = System::currentTimeMillis,
    private val executor: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "crumb").apply { isDaemon = true }
    },
) {
    private val base = baseUrl.trimEnd('/')
    @Volatile private var identity: Identity? = null
    private var token: String? = null // touched on the executor only
    private var queue: MutableList<Queued>? = null
    private var timer: java.util.concurrent.ScheduledFuture<*>? = null

    var onSent: ((ref: String, shortId: String) -> Unit)? = null
    var onDropped: ((ref: String, error: String) -> Unit)? = null

    fun identify(identity: Identity?) {
        executor.execute { this.identity = identity; token = null }
        flush()
    }

    /** Saves the report and tries to send it. Returns its ref at once. */
    fun submit(type: FeedbackType, title: String, body: String? = null): String {
        val clean = title.trim()
        require(clean.isNotEmpty()) { "Crumb: title is empty" }
        val ref = UUID.randomUUID().toString()
        val writtenAt = Instant.ofEpochMilli(clock()).toString()
        executor.execute {
            val q = load()
            q.add(Queued(ref, type.wire, clean.take(300), body?.take(20_000), writtenAt, 0, 0))
            while (q.size > MAX_QUEUE) {
                val old = q.removeAt(0)
                onDropped?.invoke(old.ref, "queue_full")
            }
            save()
            runFlush(false)
        }
        return ref
    }

    /** Sends what is due. force = send now even if a wait is running (network came back). */
    fun flush(force: Boolean = false) {
        executor.execute { runFlush(force) }
    }

    /** Blocks until queued work is done; returns how many reports still wait. For tests and shutdown. */
    fun drain(force: Boolean = false): Int =
        executor.submit<Int> { runFlush(force); load().size }.get(60, TimeUnit.SECONDS)

    fun pending(): Int = executor.submit<Int> { load().size }.get(10, TimeUnit.SECONDS)

    /** The customer's own requests, newest first. Blocks: call it off the main thread. */
    fun myRequests(): List<MyRequest> = executor.submit<List<MyRequest>> {
        val (headers, who) = auth()
        val qs = buildList {
            who["workspace_slug"]?.let { add("workspace=" + enc(it)) }
            who["account_user_email"]?.let { add("email=" + enc(it)) }
        }.joinToString("&")
        var res = transport.get("$base/api/v1/items?$qs", headers)
        if (res.status == 401 && identity is Identity.Token) {
            token = null
            res = transport.get("$base/api/v1/items?$qs", auth().first)
        }
        check(res.status in 200..299) { "Crumb: ${res.status}" }
        val items = Json.parseToJsonElement(res.body).jsonObject["items"] as? JsonArray ?: JsonArray(emptyList())
        items.map {
            val o = it.jsonObject
            MyRequest(o.str("short_id") ?: "", o.str("title") ?: "", o.str("status") ?: "", o.str("turn"), o.str("updated_at") ?: "")
        }
    }.get(60, TimeUnit.SECONDS)

    fun shutdown() { executor.shutdown() }

    // ── internals (executor thread only) ────────────────────────────

    private fun runFlush(force: Boolean) {
        val q = load()
        val now = clock()
        for (item in q.toList()) {
            if (now - Instant.parse(item.writtenAt).toEpochMilli() > MAX_AGE_MS) {
                q.remove(item); onDropped?.invoke(item.ref, "too_old"); continue
            }
            if (!force && item.nextAt > now) continue
            val id = identity ?: break
            var out = send(item)
            if (out == Outcome.AUTH && id is Identity.Token) { token = null; out = send(item) }
            when (out) {
                Outcome.SENT, Outcome.DROP -> continue
                Outcome.RETRY, Outcome.AUTH -> {
                    item.tries += 1
                    item.nextAt = clock() + backoff(item.tries)
                    break
                }
            }
        }
        save()
        schedule(q)
    }

    private fun schedule(q: List<Queued>) {
        timer?.cancel(false)
        val next = q.minOfOrNull { it.nextAt } ?: return
        val wait = (next - clock()).coerceAtLeast(0)
        if (wait > 0) timer = executor.schedule({ runFlush(false) }, wait, TimeUnit.MILLISECONDS)
    }

    private fun send(item: Queued): Outcome {
        val (headers, who) = try { auth() } catch (e: Exception) { return Outcome.AUTH }
        val c = context
        val body = buildJsonObject {
            who.forEach { (k, v) -> put(k, v) }
            put("type", item.type)
            put("title", item.title)
            item.body?.let { put("body", it) }
            put("client_ref", item.ref)
            put("context", buildJsonObject {
                c.platform?.let { put("platform", it) }
                c.os?.let { put("os", it) }
                c.device?.let { put("device", it) }
                c.appVersion?.let { put("app_version", it) }
                c.channel?.let { put("channel", it) }
                c.locale?.let { put("locale", it) }
                put("written_at", item.writtenAt)
            })
        }
        val res = try {
            transport.post("$base/api/v1/items", headers + ("Content-Type" to "application/json"), body.toString())
        } catch (e: Exception) {
            return Outcome.RETRY
        }
        if (res.status in 200..299) {
            val shortId = runCatching { Json.parseToJsonElement(res.body).jsonObject.str("short_id") }.getOrNull() ?: ""
            queue?.removeAll { it.ref == item.ref }
            onSent?.invoke(item.ref, shortId)
            return Outcome.SENT
        }
        if (res.status == 401) return Outcome.AUTH
        if (res.status == 408 || res.status == 429 || res.status >= 500) return Outcome.RETRY
        val error = runCatching { Json.parseToJsonElement(res.body).jsonObject.str("error") }.getOrNull() ?: "http_${res.status}"
        queue?.removeAll { it.ref == item.ref }
        onDropped?.invoke(item.ref, error)
        return Outcome.DROP
    }

    private fun auth(): Pair<Map<String, String>, Map<String, String>> =
        when (val id = identity ?: error("Crumb: call identify() first")) {
            is Identity.Token -> {
                val t = token ?: id.token().also { token = it }
                mapOf("Authorization" to "Bearer $t") to emptyMap()
            }
            is Identity.Email -> emptyMap<String, String>() to buildMap {
                put("account_user_email", id.email)
                workspace?.let { put("workspace_slug", it) }
                id.name?.let { put("account_user_name", it) }
                id.company?.let { put("account_name", it) }
            }
        }

    private fun load(): MutableList<Queued> {
        queue?.let { return it }
        val q = runCatching {
            (Json.parseToJsonElement(store.load() ?: "[]") as JsonArray).mapNotNull { Queued.from(it) }.toMutableList()
        }.getOrElse { mutableListOf() }
        queue = q
        return q
    }

    private fun save() {
        store.save(JsonArray(load().map { it.json() }).toString())
    }

    private enum class Outcome { SENT, RETRY, DROP, AUTH }

    internal class Queued(
        val ref: String, val type: String, val title: String, val body: String?,
        val writtenAt: String, var tries: Int, var nextAt: Long,
    ) {
        fun json(): JsonObject = buildJsonObject {
            put("ref", ref); put("type", type); put("title", title); body?.let { put("body", it) }
            put("writtenAt", writtenAt); put("tries", tries); put("nextAt", nextAt)
        }

        companion object {
            fun from(e: JsonElement): Queued? = runCatching {
                val o = e.jsonObject
                Queued(
                    o.str("ref")!!, o.str("type")!!, o.str("title")!!, o.str("body"), o.str("writtenAt")!!,
                    o["tries"]?.jsonPrimitive?.intOrNull ?: 0, o["nextAt"]?.jsonPrimitive?.long ?: 0,
                )
            }.getOrNull()
        }
    }

    companion object {
        const val MAX_QUEUE = 100
        const val MAX_AGE_MS = 30L * 24 * 3600 * 1000
        fun backoff(tries: Int): Long = minOf(5_000L shl (tries - 1).coerceIn(0, 20), 30 * 60_000L)
        private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8")
    }
}

private fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.contentOrNull

data class HttpResponse(val status: Int, val body: String)

interface Transport {
    fun post(url: String, headers: Map<String, String>, body: String): HttpResponse
    fun get(url: String, headers: Map<String, String>): HttpResponse
}

/** HttpURLConnection: in every Android and JVM runtime, no extra dependency. */
class HttpTransport(private val timeoutMs: Int = 15_000) : Transport {
    override fun post(url: String, headers: Map<String, String>, body: String) = call("POST", url, headers, body)
    override fun get(url: String, headers: Map<String, String>) = call("GET", url, headers, null)

    private fun call(method: String, url: String, headers: Map<String, String>, body: String?): HttpResponse {
        val c = java.net.URL(url).openConnection() as java.net.HttpURLConnection
        try {
            c.requestMethod = method
            c.connectTimeout = timeoutMs
            c.readTimeout = timeoutMs
            c.setRequestProperty("User-Agent", "CrumbAndroid/0.1.0")
            headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
            if (body != null) {
                c.doOutput = true
                c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = c.responseCode
            val stream = if (status >= 400) c.errorStream else c.inputStream
            return HttpResponse(status, stream?.bufferedReader()?.use { it.readText() } ?: "")
        } finally {
            c.disconnect()
        }
    }
}
