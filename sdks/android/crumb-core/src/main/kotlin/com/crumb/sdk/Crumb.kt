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
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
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

data class MyRequest(
    val shortId: String, val title: String, val status: String, val turn: String?, val updatedAt: String,
    val type: FeedbackType? = null, val merged: Boolean = false, val lastTeamReplyAt: String? = null,
    /** Your team answered since the customer last opened it on this phone. */
    val unread: Boolean = false,
)

/** A screenshot, a photo or another file to send with a report or a reply. */
data class FileInput(
    val file: java.io.File, val mime: String = "image/jpeg",
    val name: String = "screenshot." + if (mime == "image/png") "png" else "jpg",
)

data class ThreadFile(val id: String, val name: String, val mime: String, val size: Long, val url: String)
data class ThreadMessage(val id: String, val fromTeam: Boolean, val author: String, val body: String, val createdAt: String, val files: List<ThreadFile>)

/** One request with its messages. */
data class FeedbackThread(
    val shortId: String, val title: String, val type: FeedbackType, val status: String, val statusReason: String?,
    val merged: Boolean, val team: String, val messages: List<ThreadMessage>,
)

/** voice: this workspace turns recordings into text (voiceDraft). */
data class Profile(val team: String, val accent: String?, val voice: Boolean = false)

/** What Crumb heard in a recording, for the customer to check. type is null when it couldn't tell. */
data class VoiceDraft(val type: FeedbackType?, val title: String, val body: String)
sealed interface SubmitState {
    data object Sent : SubmitState
    data object Waiting : SubmitState
    data class Refused(val code: String) : SubmitState
}

data class WaitingReport(val ref: String, val title: String, val writtenAt: String)

/** code: Crumb's error code ("submitter_blocked"), or "offline", or "http_500". */
class CrumbException(val code: String, val status: Int = 0) : Exception("Crumb: $code")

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
    /** Where voice notes wait until sent. Null: the app's file is used in place. */
    private val voiceDir: java.io.File? = null,
    private val seenStore: QueueStore = MemoryStore(),
) {
    private val base = baseUrl.trimEnd('/')
    @Volatile private var identity: Identity? = null
    private var owner: String? = null // executor only
    private val refused = mutableMapOf<String, String>() // executor only; this run of the app
    private val listeners = java.util.concurrent.CopyOnWriteArraySet<() -> Unit>()
    private var token: String? = null // touched on the executor only
    private var queue: MutableList<Queued>? = null
    private var timer: java.util.concurrent.ScheduledFuture<*>? = null

    var onSent: ((ref: String, shortId: String) -> Unit)? = null
    var onDropped: ((ref: String, error: String) -> Unit)? = null

    /**
     * `user` is your own id for the person. On a phone that people share, it
     * keeps a report written offline with whoever wrote it.
     */
    @JvmOverloads
    fun identify(identity: Identity?, user: String? = null) {
        executor.execute {
            this.identity = identity
            token = null
            owner = when (identity) { null -> null; is Identity.Email -> user ?: identity.email; is Identity.Token -> user }
            changed()
        }
        flush()
    }

    /** Called on the SDK's thread when the queue, the identity or a read mark changes. Returns the undo. */
    fun subscribe(f: () -> Unit): () -> Unit {
        listeners.add(f)
        return { listeners.remove(f) }
    }

    private fun changed() = listeners.forEach { it() }

    /** Saves the report and tries to send it. Returns its ref at once. Files are copied, so the app may delete its own. */
    @JvmOverloads
    fun submit(type: FeedbackType, title: String, body: String? = null, files: List<FileInput> = emptyList()): String {
        val clean = title.trim()
        require(clean.isNotEmpty()) { "Crumb: title is empty" }
        val kept = keep(files)
        return enqueue { ref, at -> Queued(ref, "report", type.wire, clean.take(300), body?.take(20_000), at, 0, 0, files = kept) }
    }

    /** One tap: thumbs up or down on a screen or feature, with optional words. Lands in Crumb's Signals. */
    fun react(target: String, up: Boolean, comment: String? = null): String {
        val t = target.trim().take(80)
        require(t.isNotEmpty()) { "Crumb: target is empty" }
        return enqueue { ref, at ->
            Queued(ref, "reaction", "idea", t, comment?.trim()?.take(2_000)?.ifEmpty { null }, at, 0, 0, target = t, reaction = if (up) "up" else "down")
        }
    }

    /**
     * A recorded voice note (m4a, aac, mp3, ogg, webm or wav), filed as a request.
     * The SDK keeps its own copy until it is sent, so the app may delete its file.
     * Leave `type` out and Crumb reads it from the recording.
     */
    @JvmOverloads
    fun submitVoice(
        file: java.io.File, mime: String = "audio/mp4", type: FeedbackType? = null, title: String = "Voice note",
        body: String? = null, files: List<FileInput> = emptyList(),
    ): String {
        require(file.isFile) { "Crumb: no such file" }
        // Copied now, on the caller's thread, so the app can delete its file on return.
        val kept = voiceDir?.let { dir ->
            dir.mkdirs()
            java.io.File(dir, "${UUID.randomUUID()}.${ext(mime)}").also { file.copyTo(it, overwrite = true) }
        } ?: file
        val pictures = keep(files)
        return enqueue { ref, at ->
            Queued(ref, "voice", type?.wire, title.trim().ifEmpty { "Voice note" }.take(300), body?.trim()?.take(20_000)?.ifEmpty { null }, at, 0, 0,
                filePath = kept.path, mime = mime, files = pictures)
        }
    }

    // Copies of the pictures, next to the voice notes. One that can't be read
    // is left out: the words matter more.
    private fun keep(files: List<FileInput>): MutableList<QueuedFile> = files.take(MAX_FILES).mapNotNull { f ->
        val dir = voiceDir ?: return@mapNotNull QueuedFile(f.file.path, f.mime, f.name)
        runCatching {
            dir.mkdirs()
            val copy = java.io.File(dir, UUID.randomUUID().toString())
            f.file.copyTo(copy, overwrite = true)
            QueuedFile(copy.path, f.mime, f.name)
        }.getOrNull()
    }.toMutableList()

    private fun enqueue(make: (ref: String, writtenAt: String) -> Queued): String {
        val ref = UUID.randomUUID().toString()
        val writtenAt = iso(clock())
        executor.execute {
            val q = load()
            q.add(make(ref, writtenAt).also { it.owner = owner })
            while (q.size > MAX_QUEUE) {
                val old = q.removeAt(0)
                forget(old)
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

    /** Requests still on this phone, newest first, for a "waiting to send" list. */
    fun waiting(): List<WaitingReport> = blocking {
        load().filter { it.kind != "reaction" && mine(it) }.map { WaitingReport(it.ref, it.title, it.writtenAt) }.asReversed().toList()
    }

    /** What became of a report: still waiting, sent, or refused with Crumb's error code. */
    fun state(ref: String): SubmitState = blocking {
        val code = refused[ref]
        when {
            code != null -> SubmitState.Refused(code)
            load().any { it.ref == ref } -> SubmitState.Waiting
            else -> SubmitState.Sent
        }
    }

    private fun mine(item: Queued) = item.owner == null || owner == null || item.owner == owner

    // The calls below block: call them off the main thread. They throw CrumbException.

    /** Your workspace's name and color, for the ready-made screens. */
    fun profile(): Profile = blocking {
        val ws = call("me")["workspace"] as? JsonObject
        Profile(ws?.str("name") ?: "", ws?.str("accent"), ws?.str("voice") == "true")
    }

    /** The customer's own requests, newest first. */
    fun myRequests(): List<MyRequest> = blocking { requests() }

    /** Requests your team answered since the customer last opened them here. */
    fun unreadCount(): Int = blocking { requests().count { it.unread } }

    private fun requests(): List<MyRequest> {
        val seen = seen()
        // A reply from long before the customer first opened it here is not news.
        val news = iso(clock() - 14L * 24 * 3600_000)
        return (call("items")["items"] as? JsonArray).orEmpty().map {
            val o = it.jsonObject
            val id = o.str("short_id") ?: ""
            val last = o.str("last_vendor_reply_at")
            MyRequest(
                id, o.str("title") ?: "", o.str("status") ?: "", o.str("turn"), o.str("updated_at") ?: "",
                type(o.str("type")), o.str("merged") == "true", last, last != null && last > (seen[id] ?: news),
            )
        }
    }

    /** One request with its messages. Opening it marks your team's replies as read. */
    fun thread(shortId: String): FeedbackThread = blocking {
        val j = call("items/" + enc(shortId))
        val item = j["item"] as? JsonObject ?: JsonObject(emptyMap())
        val messages = (j["messages"] as? JsonArray).orEmpty().map { it.jsonObject }.map { m ->
            ThreadMessage(
                m.str("id") ?: "", m.str("kind") == "vendor", m.str("author_name") ?: "", m.str("body") ?: "", m.str("created_at") ?: "",
                (m["attachments"] as? JsonArray).orEmpty().map { it.jsonObject }.map { a ->
                    ThreadFile(a.str("id") ?: "", a.str("filename") ?: "", a.str("content_type") ?: "", a.str("size_bytes")?.toLongOrNull() ?: 0, a.str("url") ?: "")
                },
            )
        }
        messages.lastOrNull { it.fromTeam }?.let { last ->
            val seen = seen()
            if (last.createdAt > (seen[shortId] ?: "")) {
                seen[shortId] = last.createdAt
                seenStore.save(JsonObject(seen.mapValues { JsonPrimitive(it.value) }).toString())
                changed()
            }
        }
        FeedbackThread(
            item.str("short_id") ?: shortId, item.str("title") ?: "", type(item.str("type")) ?: FeedbackType.IDEA, item.str("status") ?: "",
            item.str("status_reason"), item.str("merged") == "true", (j["workspace"] as? JsonObject)?.str("name") ?: "", messages,
        )
    }

    /**
     * Answers on a request. Sent at once, not queued: on an error, keep the
     * customer's text and let them try again.
     */
    @JvmOverloads
    fun reply(shortId: String, body: String, files: List<FileInput> = emptyList()): Unit = blocking {
        val ids = files.take(MAX_FILES).map { f ->
            val q = QueuedFile(f.file.path, f.mime, f.name)
            var up = authed().let { (h, w) -> upload(q, h, w) }
            if (up.outcome == Outcome.AUTH) { token = null; up = authed().let { (h, w) -> upload(q, h, w) } }
            up.id ?: throw CrumbException(up.error)
        }
        call("items/" + enc(shortId), buildJsonObject {
            put("body", body.trim().take(20_000))
            if (ids.isNotEmpty()) put("attachment_ids", JsonArray(ids.map { JsonPrimitive(it) }))
        })
    }

    /**
     * Turns a recording into a filled-in form for the customer to check. Crumb
     * stores nothing. It can take over a minute, on the caller's thread. When
     * it fails, send the recording with submitVoice() instead.
     */
    fun voiceDraft(file: java.io.File, mime: String = "audio/mp4"): VoiceDraft {
        val bytes = runCatching { file.readBytes() }.getOrNull() ?: throw CrumbException("file_unreadable")
        var again = false
        while (true) {
            val (headers, who) = blocking { if (again) token = null; authed() }
            val res = try {
                transport.upload("$base/api/v1/voice-drafts", headers, who, "voice-note.${ext(mime)}", mime, bytes, VOICE_TIMEOUT_MS)
            } catch (e: java.io.IOException) {
                throw CrumbException("offline")
            }
            if (res.status == 401 && !again && identity is Identity.Token) { again = true; continue }
            val j = runCatching { Json.parseToJsonElement(res.body).jsonObject }.getOrNull()
            if (res.status !in 200..299) throw CrumbException(j?.str("error") ?: "http_${res.status}", res.status)
            return VoiceDraft(type(j?.str("type")), j?.str("title") ?: "", j?.str("body") ?: "")
        }
    }

    /**
     * Push notifications when your team replies. [token] is this phone's
     * Firebase Cloud Messaging token. Call it after identify(), at each start
     * and in onNewToken. Waits for the network: call it off the main thread.
     */
    fun registerPush(token: String): Unit = blocking {
        call("devices", buildJsonObject {
            put("token", token)
            put("platform", context.platform ?: "android")
            context.locale?.let { put("locale", it.take(16)) }
        })
    }

    /** Call it at sign-out, before identify(null). Waits for the network. */
    fun unregisterPush(token: String): Unit = blocking {
        call("devices", buildJsonObject { put("token", token) }, delete = true)
    }

    private fun <T> blocking(f: () -> T): T = try {
        executor.submit<T> { f() }.get(90, TimeUnit.SECONDS)
    } catch (e: java.util.concurrent.ExecutionException) {
        throw e.cause ?: e
    }

    private fun authed() = try { auth() } catch (e: Exception) { throw CrumbException(if (identity == null) "not_identified" else "token_unavailable") }

    // One call as the customer: a fresh token once on 401.
    private fun call(path: String, body: JsonObject? = null, delete: Boolean = false): JsonObject {
        var again = false
        while (true) {
            val (headers, who) = authed()
            val res = try {
                if (body == null) {
                    val qs = buildList {
                        who["workspace_slug"]?.let { add("workspace=" + enc(it)) }
                        who["account_user_email"]?.let { add("email=" + enc(it)) }
                    }.joinToString("&")
                    transport.get("$base/api/v1/$path" + if (qs.isEmpty()) "" else "?$qs", headers)
                } else {
                    val full = JsonObject(who.mapValues { JsonPrimitive(it.value) } + body)
                    val h = headers + ("Content-Type" to "application/json")
                    if (delete) transport.delete("$base/api/v1/$path", h, full.toString()) else transport.post("$base/api/v1/$path", h, full.toString())
                }
            } catch (e: java.io.IOException) {
                throw CrumbException("offline")
            }
            if (res.status == 401 && !again && identity is Identity.Token) { token = null; again = true; continue }
            val json = runCatching { Json.parseToJsonElement(res.body).jsonObject }.getOrNull()
            if (res.status !in 200..299) throw CrumbException(json?.str("error") ?: "http_${res.status}", res.status)
            return json ?: JsonObject(emptyMap())
        }
    }

    private fun seen(): MutableMap<String, String> = runCatching {
        Json.parseToJsonElement(seenStore.load() ?: "{}").jsonObject.mapValues { it.value.jsonPrimitive.content }.toMutableMap()
    }.getOrElse { mutableMapOf() }

    fun shutdown() { executor.shutdown() }

    // ── internals (executor thread only) ────────────────────────────

    private fun runFlush(force: Boolean) {
        val q = load()
        val now = clock()
        for (item in q.toList()) {
            if (now - (millis(item.writtenAt) ?: now) > MAX_AGE_MS) {
                q.remove(item); forget(item); onDropped?.invoke(item.ref, "too_old"); continue
            }
            if (!force && item.nextAt > now) continue
            val id = identity ?: break
            if (!mine(item)) continue // someone else's, until they sign in again
            var out = send(item)
            if (out == Outcome.AUTH && id is Identity.Token) { token = null; out = send(item) }
            when (out) {
                Outcome.SENT, Outcome.DROP, Outcome.SKIP -> continue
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
        if (!mine(item)) return Outcome.SKIP // the token just told us who this is
        val ids = mutableListOf<String>()
        if (item.kind == "voice") {
            if (item.attachmentId == null) {
                val mime = item.mime ?: "audio/mp4"
                val up = upload(QueuedFile(item.filePath ?: "", mime, "voice-note.${ext(mime)}"), headers, who)
                if (up.id == null) return if (up.outcome == Outcome.DROP) drop(item, up.error) else up.outcome
                item.attachmentId = up.id
                save()
            }
            ids += item.attachmentId!!
        }
        for (f in item.files.toList()) {
            if (f.attachmentId == null) {
                val up = upload(f, headers, who)
                if (up.id == null) {
                    // A picture that is gone or refused must not cost the customer their words.
                    if (up.outcome != Outcome.DROP) return up.outcome
                    item.files.remove(f)
                    removeCopy(f.path)
                    continue
                }
                f.attachmentId = up.id
                save()
            }
            ids += f.attachmentId!!
        }
        val c = context
        val reaction = item.kind == "reaction"
        val body = buildJsonObject {
            who.forEach { (k, v) -> put(k, v) }
            if (reaction) {
                put("target", item.target ?: item.title)
                put("reaction", item.reaction ?: "up")
                item.body?.let { put("comment", it) }
            } else {
                item.type?.let { put("type", it) }
                put("title", item.title)
                item.body?.let { put("body", it) }
            }
            if (item.kind == "voice") put("voice", true)
            if (ids.isNotEmpty()) put("attachment_ids", JsonArray(ids.map { JsonPrimitive(it) }))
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
            transport.post("$base/api/v1/" + (if (reaction) "reactions" else "items"), headers + ("Content-Type" to "application/json"), body.toString())
        } catch (e: Exception) {
            return Outcome.RETRY
        }
        if (res.status in 200..299) {
            val shortId = runCatching { Json.parseToJsonElement(res.body).jsonObject.str("short_id") }.getOrNull() ?: ""
            queue?.removeAll { it.ref == item.ref }
            forget(item)
            onSent?.invoke(item.ref, shortId)
            return Outcome.SENT
        }
        if (res.status == 401) return Outcome.AUTH
        if (res.status == 408 || res.status == 429 || res.status >= 500) return Outcome.RETRY
        // An older self-hosted Crumb wants a type on a voice note too.
        if (item.kind == "voice" && item.type == null && res.status == 400) {
            item.type = "idea"
            return send(item)
        }
        return drop(item, runCatching { Json.parseToJsonElement(res.body).jsonObject.str("error") }.getOrNull() ?: "http_${res.status}")
    }

    private fun drop(item: Queued, error: String): Outcome {
        refused[item.ref] = error
        queue?.removeAll { it.ref == item.ref }
        forget(item)
        onDropped?.invoke(item.ref, error)
        return Outcome.DROP
    }

    private class Upload(val id: String?, val outcome: Outcome, val error: String = "")

    // One file. Its id is saved on the queued report, so a retry after this
    // point does not upload it again.
    private fun upload(f: QueuedFile, headers: Map<String, String>, who: Map<String, String>): Upload {
        val bytes = runCatching { java.io.File(f.path).readBytes() }.getOrNull() ?: return Upload(null, Outcome.DROP, "file_unreadable")
        val res = try {
            transport.upload("$base/api/v1/uploads", headers, who, f.name.replace(Regex("[\"\r\n]"), ""), f.mime, bytes)
        } catch (e: Exception) {
            return Upload(null, Outcome.RETRY, "offline")
        }
        val json = runCatching { Json.parseToJsonElement(res.body).jsonObject }.getOrNull()
        val error = json?.str("error") ?: "http_${res.status}"
        return when {
            res.status in 200..299 -> json?.str("id")?.let { Upload(it, Outcome.SENT) } ?: Upload(null, Outcome.RETRY, "no_id")
            res.status == 401 -> Upload(null, Outcome.AUTH, error)
            res.status == 408 || res.status == 429 || res.status >= 500 -> Upload(null, Outcome.RETRY, error)
            else -> Upload(null, Outcome.DROP, error)
        }
    }

    // The SDK's own copies go once the report is done with.
    private fun forget(item: Queued) {
        item.filePath?.let { removeCopy(it) }
        item.files.forEach { removeCopy(it.path) }
    }

    private fun removeCopy(path: String) {
        val dir = voiceDir ?: return
        val f = java.io.File(path)
        if (f.parentFile?.canonicalPath == dir.canonicalPath) f.delete()
    }

    private fun auth(): Pair<Map<String, String>, Map<String, String>> =
        when (val id = identity ?: error("Crumb: call identify() first")) {
            is Identity.Token -> {
                val t = token ?: id.token().also { token = it; if (owner == null) owner = subject(it) }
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
        changed()
    }

    private enum class Outcome { SENT, RETRY, DROP, AUTH, SKIP }

    internal class QueuedFile(val path: String, val mime: String, val name: String, var attachmentId: String? = null)

    internal class Queued(
        // A voice note can have no type: Crumb reads it from the recording.
        val ref: String, val kind: String, var type: String?, val title: String, val body: String?,
        val writtenAt: String, var tries: Int, var nextAt: Long,
        val target: String? = null, val reaction: String? = null,
        val filePath: String? = null, val mime: String? = null, var attachmentId: String? = null,
        val files: MutableList<QueuedFile> = mutableListOf(), var owner: String? = null,
    ) {
        fun json(): JsonObject = buildJsonObject {
            put("ref", ref); put("kind", kind); type?.let { put("type", it) }; put("title", title); body?.let { put("body", it) }
            put("writtenAt", writtenAt); put("tries", tries); put("nextAt", nextAt)
            target?.let { put("target", it) }; reaction?.let { put("reaction", it) }
            filePath?.let { put("filePath", it) }; mime?.let { put("mime", it) }; attachmentId?.let { put("attachmentId", it) }
            owner?.let { put("owner", it) }
            if (files.isNotEmpty()) put("files", JsonArray(files.map { f ->
                buildJsonObject { put("path", f.path); put("mime", f.mime); put("name", f.name); f.attachmentId?.let { put("attachmentId", it) } }
            }))
        }

        companion object {
            fun from(e: JsonElement): Queued? = runCatching {
                val o = e.jsonObject
                Queued(
                    o.str("ref")!!, o.str("kind") ?: "report", o.str("type"), o.str("title")!!, o.str("body"), o.str("writtenAt")!!,
                    o["tries"]?.jsonPrimitive?.intOrNull ?: 0, o["nextAt"]?.jsonPrimitive?.long ?: 0,
                    o.str("target"), o.str("reaction"), o.str("filePath"), o.str("mime"), o.str("attachmentId"),
                    (o["files"] as? JsonArray).orEmpty().map { it.jsonObject }
                        .map { QueuedFile(it.str("path")!!, it.str("mime")!!, it.str("name")!!, it.str("attachmentId")) }.toMutableList(),
                    o.str("owner"),
                )
            }.getOrNull()
        }
    }

    companion object {
        const val VERSION = "0.2.0"
        const val MAX_QUEUE = 100
        const val MAX_FILES = 5
        const val MAX_VOICE_MS = 120_000L
        private const val VOICE_TIMEOUT_MS = 100_000
        const val MAX_AGE_MS = 30L * 24 * 3600 * 1000
        fun backoff(tries: Int): Long = minOf(5_000L shl (tries - 1).coerceIn(0, 20), 30 * 60_000L)
        private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8")
        // java.time needs Android 8, and this SDK runs on 7.
        private fun format(p: String) = SimpleDateFormat(p, Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
        private fun iso(ms: Long) = format("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").format(Date(ms))

        /** Epoch milliseconds of an ISO time Crumb or this SDK wrote. */
        fun millis(iso: String): Long? = runCatching {
            format("yyyy-MM-dd'T'HH:mm:ss").parse(iso.take(19))!!.time + (Regex("\\.(\\d{3})").find(iso)?.groupValues?.get(1)?.toLong() ?: 0)
        }.getOrNull()

        private fun type(s: String?) = FeedbackType.entries.firstOrNull { it.wire == s }

        /** The `sub` of a widget token, read without checking it (Crumb checks it). */
        internal fun subject(jwt: String): String? = runCatching {
            val json = String(base64Url(jwt.split(".")[1]), Charsets.UTF_8)
            Json.parseToJsonElement(json).jsonObject.str("sub")
        }.getOrNull()

        // java.util.Base64 needs Android 8, and this SDK runs on 7.
        private fun base64Url(s: String): ByteArray {
            val abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
            val out = java.io.ByteArrayOutputStream()
            var bits = 0
            var n = 0
            for (ch in s.trimEnd('=')) {
                bits = (bits shl 6) or abc.indexOf(ch).also { require(it >= 0) }
                n += 6
                if (n >= 8) { n -= 8; out.write((bits shr n) and 255); bits = bits and ((1 shl n) - 1) }
            }
            return out.toByteArray()
        }
        internal fun ext(mime: String) = when (mime.substringAfter('/').removePrefix("x-")) {
            "mp4", "m4a" -> "m4a"; "mpeg" -> "mp3"; "wav" -> "wav"; "ogg" -> "ogg"; "webm" -> "webm"; "aac" -> "aac"; else -> "m4a"
        }
    }
}

private fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.contentOrNull

data class HttpResponse(val status: Int, val body: String)

interface Transport {
    fun post(url: String, headers: Map<String, String>, body: String): HttpResponse
    fun get(url: String, headers: Map<String, String>): HttpResponse
    fun delete(url: String, headers: Map<String, String>, body: String): HttpResponse = throw java.io.IOException("delete is not supported")
    /** multipart/form-data: the text fields, then one `file` part. */
    fun upload(url: String, headers: Map<String, String>, fields: Map<String, String>, fileName: String, mime: String, bytes: ByteArray): HttpResponse =
        throw UnsupportedOperationException("upload")
    /** The same, for an answer that can take a while. */
    fun upload(url: String, headers: Map<String, String>, fields: Map<String, String>, fileName: String, mime: String, bytes: ByteArray, timeoutMs: Int): HttpResponse =
        upload(url, headers, fields, fileName, mime, bytes)
}

/** HttpURLConnection: in every Android and JVM runtime, no extra dependency. */
class HttpTransport(private val timeoutMs: Int = 15_000) : Transport {
    override fun post(url: String, headers: Map<String, String>, body: String) = call("POST", url, headers, body)
    override fun get(url: String, headers: Map<String, String>) = call("GET", url, headers, null as ByteArray?)
    override fun delete(url: String, headers: Map<String, String>, body: String) = call("DELETE", url, headers, body)

    override fun upload(url: String, headers: Map<String, String>, fields: Map<String, String>, fileName: String, mime: String, bytes: ByteArray) =
        upload(url, headers, fields, fileName, mime, bytes, timeoutMs)

    override fun upload(url: String, headers: Map<String, String>, fields: Map<String, String>, fileName: String, mime: String, bytes: ByteArray, timeoutMs: Int): HttpResponse {
        val boundary = "crumb" + UUID.randomUUID().toString().replace("-", "")
        val out = java.io.ByteArrayOutputStream()
        fun line(s: String) = out.write((s + "\r\n").toByteArray(Charsets.UTF_8))
        fields.forEach { (k, v) ->
            line("--$boundary"); line("Content-Disposition: form-data; name=\"$k\""); line(""); line(v)
        }
        line("--$boundary")
        line("Content-Disposition: form-data; name=\"file\"; filename=\"$fileName\"")
        line("Content-Type: $mime")
        line("")
        out.write(bytes)
        line("")
        line("--$boundary--")
        return call("POST", url, headers + ("Content-Type" to "multipart/form-data; boundary=$boundary"), out.toByteArray(), timeoutMs)
    }

    private fun call(method: String, url: String, headers: Map<String, String>, body: String?): HttpResponse =
        call(method, url, headers, body?.toByteArray(Charsets.UTF_8))

    private fun call(method: String, url: String, headers: Map<String, String>, body: ByteArray?, timeoutMs: Int = this.timeoutMs): HttpResponse {
        val c = java.net.URL(url).openConnection() as java.net.HttpURLConnection
        try {
            c.requestMethod = method
            c.connectTimeout = timeoutMs
            c.readTimeout = timeoutMs
            c.setRequestProperty("User-Agent", "CrumbAndroid/${Crumb.VERSION}")
            headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
            if (body != null) {
                c.doOutput = true
                c.outputStream.use { it.write(body) }
            }
            val status = c.responseCode
            val stream = if (status >= 400) c.errorStream else c.inputStream
            return HttpResponse(status, stream?.bufferedReader()?.use { it.readText() } ?: "")
        } finally {
            c.disconnect()
        }
    }
}
