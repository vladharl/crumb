import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Crumb for iOS: an offline queue in front of Crumb's public items API.
// Same rules as the Android and React Native SDKs:
//  - submit() saves first, then sends. Nothing is lost while offline.
//  - Each report has a client_ref. Crumb answers a resend of the same ref
//    with the first item, so a retry never makes a duplicate.
//  - 2xx: done. 401: ask the app for a fresh token once, then wait.
//    408, 429, 5xx and network errors: wait (5 s doubling, at most 30 min).
//    Any other 4xx: the report can never be accepted, so it is dropped.
//  - At most 100 reports wait (the oldest goes first); a report older than
//    30 days is dropped.

public enum FeedbackType: String, Codable, Sendable {
    case bug, idea, question
}

public enum Identity: Sendable {
    /// Recommended: your backend signs a widget token. Called again when it expires.
    case token(@Sendable () async throws -> String)
    /// Self-host only (Crumb Cloud refuses it): the app vouches for the email.
    case email(String, name: String? = nil, company: String? = nil)
}

public struct DeviceContext: Sendable, Equatable {
    public var platform: String?
    public var os: String?
    public var device: String?
    public var appVersion: String?
    public var channel: String?
    public var locale: String?

    public init(platform: String? = nil, os: String? = nil, device: String? = nil,
                appVersion: String? = nil, channel: String? = nil, locale: String? = nil) {
        self.platform = platform; self.os = os; self.device = device
        self.appVersion = appVersion; self.channel = channel; self.locale = locale
    }
}

public struct MyRequest: Sendable, Equatable {
    public let shortId: String
    public let title: String
    public let status: String
    public let turn: String?
    public let updatedAt: String
    public var type: FeedbackType? = nil
    public var merged = false
    public var lastTeamReplyAt: String? = nil
    /// Your team answered since the customer last opened it on this phone.
    public var unread = false
}

/// A screenshot, a photo or another file to send with a report or a reply.
public struct FileInput: Sendable, Equatable {
    public let url: URL
    public let mime: String
    public let name: String
    public init(url: URL, mime: String = "image/jpeg", name: String? = nil) {
        self.url = url
        self.mime = mime
        self.name = name ?? "screenshot.\(mime == "image/png" ? "png" : "jpg")"
    }
}

public struct ThreadFile: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let mime: String
    public let size: Int
    public let url: String
}

public struct ThreadMessage: Sendable, Equatable, Identifiable {
    public let id: String
    public let fromTeam: Bool
    public let author: String
    public let body: String
    public let createdAt: String
    public let files: [ThreadFile]
}

/// One request with its messages. Named FeedbackThread: Foundation has a Thread.
public struct FeedbackThread: Sendable, Equatable {
    public let shortId: String
    public let title: String
    public let type: FeedbackType
    public let status: String
    public let statusReason: String?
    public let merged: Bool
    public let team: String
    public let messages: [ThreadMessage]
}

public struct Profile: Sendable, Equatable {
    public let team: String
    public let accent: String?
    /// This workspace turns recordings into text (voiceDraft).
    public var voice = false
}

/// What Crumb heard in a recording, for the customer to check. `type` is nil when it couldn't tell.
public struct VoiceDraft: Sendable, Equatable {
    public let type: FeedbackType?
    public let title: String
    public let body: String
}

public enum SubmitState: Sendable, Equatable {
    case sent, waiting
    case refused(String)
}

public struct WaitingReport: Sendable, Equatable, Identifiable {
    public var id: String { ref }
    public let ref: String
    public let title: String
    public let writtenAt: String
}

public protocol QueueStore: Sendable {
    func load() -> Data?
    func save(_ data: Data)
}

/// A JSON file, written atomically. The default is in Application Support.
public final class FileStore: QueueStore, @unchecked Sendable {
    let url: URL
    public init(url: URL) { self.url = url }
    public static func appSupport() -> FileStore {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Crumb", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return FileStore(url: dir.appendingPathComponent("queue.json"))
    }
    public func load() -> Data? { try? Data(contentsOf: url) }
    public func save(_ data: Data) { try? data.write(to: url, options: .atomic) }
}

public final class MemoryStore: QueueStore, @unchecked Sendable {
    private let lock = NSLock()
    private var data: Data?
    public init() {}
    public func load() -> Data? { lock.lock(); defer { lock.unlock() }; return data }
    public func save(_ d: Data) { lock.lock(); data = d; lock.unlock() }
}

public struct HTTPResult: Sendable {
    public let status: Int
    public let body: Data
    public init(status: Int, body: Data) { self.status = status; self.body = body }
}

public protocol Transport: Sendable {
    func send(_ request: URLRequest) async throws -> HTTPResult
}

public struct URLSessionTransport: Transport {
    public init() {}
    public func send(_ request: URLRequest) async throws -> HTTPResult {
        var r = request
        // A request that set its own wait (a voice draft) keeps it; the default is 60.
        if r.timeoutInterval == 60 { r.timeoutInterval = 15 }
        r.setValue("CrumbiOS/\(Crumb.version)", forHTTPHeaderField: "User-Agent")
        // dataTask, not data(for:): the same code on iOS 15 and on Linux (CI).
        return try await withCheckedThrowingContinuation { cont in
            URLSession.shared.dataTask(with: r) { data, response, error in
                if let error { return cont.resume(throwing: error) }
                cont.resume(returning: HTTPResult(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data ?? Data()))
            }.resume()
        }
    }
}

struct QueuedFile: Codable, Equatable {
    let path: String
    let mime: String
    let name: String
    var attachmentId: String? = nil
}

struct Queued: Codable, Equatable {
    let ref: String
    var kind: String? = "report" // report | reaction | voice (older queues: none)
    var type: FeedbackType? // a voice note can have none: Crumb reads it from the recording
    let title: String
    let body: String?
    let writtenAt: String
    var tries: Int
    var nextAt: Double // seconds since 1970
    var target: String? = nil
    var reaction: String? = nil
    var filePath: String? = nil // voice: the SDK's own copy of the recording
    var mime: String? = nil
    var attachmentId: String? = nil // voice: set once uploaded, so a retry skips it
    var files: [QueuedFile]? = nil // screenshots and photos, uploaded one by one
    var owner: String? = nil // who wrote it, when known
}

public actor Crumb {
    public static let version = "0.2.0"
    public static let maxQueue = 100
    public static let maxAge: TimeInterval = 30 * 24 * 3600
    public static let maxFiles = 5
    public static let maxVoice: TimeInterval = 120

    private let base: String
    private let store: QueueStore
    private let transport: Transport
    private let workspace: String?
    private let now: @Sendable () -> Date
    private let voiceDir: URL?
    private let seenStore: QueueStore
    private var owner: String?
    private var identityNumber = 0
    public private(set) var context: DeviceContext
    private var identity: Identity?
    private var token: String?
    private var queue: [Queued]?
    private var timer: Task<Void, Never>?
    private var sending: Set<String> = []
    private var refused: [String: String] = [:] // this run of the app

    public var onSent: (@Sendable (_ ref: String, _ shortId: String) -> Void)?
    public var onDropped: (@Sendable (_ ref: String, _ error: String) -> Void)?

    public init(baseURL: String, store: QueueStore = FileStore.appSupport(), context: DeviceContext = DeviceContext(),
                workspace: String? = nil, transport: Transport = URLSessionTransport(),
                now: @escaping @Sendable () -> Date = { Date() }, voiceDir: URL? = nil, seenStore: QueueStore = MemoryStore()) {
        var b = baseURL
        while b.hasSuffix("/") { b.removeLast() }
        self.base = b
        self.store = store
        self.context = context
        self.workspace = workspace
        self.transport = transport
        self.now = now
        self.voiceDir = voiceDir
        self.seenStore = seenStore
    }

    /// `user` is your own id for the person. On a phone that people share, it
    /// keeps a report written offline with whoever wrote it.
    public func identify(_ identity: Identity?, user: String? = nil) async {
        self.identity = identity
        identityNumber += 1
        token = nil
        if case .email(let email, _, _) = identity { owner = user ?? email } else { owner = identity == nil ? nil : user }
        changed()
        await flush()
    }

    public func setContext(_ ctx: DeviceContext) { context = ctx }
    public func setOnSent(_ f: (@Sendable (String, String) -> Void)?) { onSent = f }
    public func setOnDropped(_ f: (@Sendable (String, String) -> Void)?) { onDropped = f }

    /// Saves the report, then tries to send what waits. Returns the report's ref once saved.
    /// Files are copied, so the app may delete its own.
    @discardableResult
    public func submit(_ type: FeedbackType, title: String, body: String? = nil, files: [FileInput] = []) async -> String {
        let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
        precondition(!clean.isEmpty, "Crumb: title is empty")
        let ref = Self.newRef()
        return await enqueue(Queued(ref: ref, kind: "report", type: type, title: String(clean.prefix(300)),
                                    body: body.map { String($0.prefix(20_000)) }, writtenAt: Self.iso(now()), tries: 0, nextAt: 0,
                                    files: keep(files, ref)))
    }

    /// One tap: thumbs up or down on a screen or feature, with optional words. Lands in Crumb's Signals.
    @discardableResult
    public func react(_ target: String, up: Bool, comment: String? = nil) async -> String {
        let t = String(target.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        precondition(!t.isEmpty, "Crumb: target is empty")
        let words = comment?.trimmingCharacters(in: .whitespacesAndNewlines)
        return await enqueue(Queued(ref: Self.newRef(), kind: "reaction", type: .idea, title: t,
                                    body: (words?.isEmpty ?? true) ? nil : String(words!.prefix(2_000)),
                                    writtenAt: Self.iso(now()), tries: 0, nextAt: 0, target: t, reaction: up ? "up" : "down"))
    }

    /// A recorded voice note (m4a, aac, mp3, ogg, webm or wav), filed as a request.
    /// The SDK keeps its own copy until it is sent, so the app may delete its file.
    /// Leave `type` out and Crumb reads it from the recording.
    @discardableResult
    public func submitVoice(fileURL: URL, mime: String = "audio/mp4", type: FeedbackType? = nil, title: String = "Voice note",
                            body: String? = nil, files: [FileInput] = []) async throws -> String {
        let ref = Self.newRef()
        var path = fileURL.path
        if let dir = voiceDir {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let copy = dir.appendingPathComponent("\(ref).\(Self.ext(mime))")
            try? FileManager.default.removeItem(at: copy)
            try FileManager.default.copyItem(at: fileURL, to: copy)
            path = copy.path
        }
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let words = body?.trimmingCharacters(in: .whitespacesAndNewlines)
        return await enqueue(Queued(ref: ref, kind: "voice", type: type, title: String((t.isEmpty ? "Voice note" : t).prefix(300)),
                                    body: (words?.isEmpty ?? true) ? nil : String(words!.prefix(20_000)),
                                    writtenAt: Self.iso(now()), tries: 0, nextAt: 0, filePath: path, mime: mime, files: keep(files, ref)))
    }

    // Copies of the pictures, next to the voice notes. One that can't be read
    // is left out: the words matter more.
    private func keep(_ files: [FileInput], _ ref: String) -> [QueuedFile]? {
        let kept = files.prefix(Self.maxFiles).enumerated().compactMap { i, f -> QueuedFile? in
            guard let dir = voiceDir else { return QueuedFile(path: f.url.path, mime: f.mime, name: f.name) }
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let copy = dir.appendingPathComponent("\(ref)-\(i)")
            try? FileManager.default.removeItem(at: copy)
            guard (try? FileManager.default.copyItem(at: f.url, to: copy)) != nil else { return nil }
            return QueuedFile(path: copy.path, mime: f.mime, name: f.name)
        }
        return kept.isEmpty ? nil : kept
    }

    private func enqueue(_ item: Queued) async -> String {
        var q = load()
        var item = item
        item.owner = owner
        q.append(item)
        while q.count > Self.maxQueue {
            let old = q.removeFirst()
            forget(old)
            onDropped?(old.ref, "queue_full")
        }
        queue = q
        save()
        await flush()
        return item.ref
    }

    public func pending() -> Int { load().count }

    /// Requests still on this phone, newest first, for a "waiting to send" list.
    public func waiting() -> [WaitingReport] {
        load().filter { $0.kind != "reaction" && mine($0) }
            .map { WaitingReport(ref: $0.ref, title: $0.title, writtenAt: $0.writtenAt) }.reversed()
    }

    /// What became of a report: still waiting, sent, or refused with Crumb's error code.
    public func state(_ ref: String) -> SubmitState {
        if let code = refused[ref] { return .refused(code) }
        return load().contains { $0.ref == ref } ? .waiting : .sent
    }

    private func mine(_ item: Queued) -> Bool { item.owner == nil || owner == nil || item.owner == owner }

    // The ready-made screens reload when the queue, the identity or a read mark changes.
    static let changedNote = Notification.Name("com.crumb.sdk.changed")
    private func changed() { NotificationCenter.default.post(name: Self.changedNote, object: nil) }

    /// Sends what is due. force: send now even if a wait is running (network came back).
    @discardableResult
    public func flush(force: Bool = false) async -> Int {
        let t = now().timeIntervalSince1970
        for item in load() {
            if let w = Self.date(item.writtenAt), t - w.timeIntervalSince1970 > Self.maxAge {
                remove(item.ref); forget(item); onDropped?(item.ref, "too_old"); continue
            }
            if !force && item.nextAt > t { continue }
            guard let id = identity else { break }
            if !mine(item) { continue } // someone else's, until they sign in again
            // Another flush may have sent it while this one waited on the network.
            guard queue?.contains(where: { $0.ref == item.ref }) == true, !sending.contains(item.ref) else { continue }
            sending.insert(item.ref)
            defer { sending.remove(item.ref) }
            var out = await send(item)
            if out == .auth, case .token = id { token = nil; out = await send(item) }
            if out == .sent || out == .drop || out == .skip { continue }
            if var q = queue, let i = q.firstIndex(where: { $0.ref == item.ref }) {
                q[i].tries += 1
                q[i].nextAt = now().timeIntervalSince1970 + Self.backoff(q[i].tries)
                queue = q
            }
            break
        }
        save()
        schedule()
        return load().count
    }

    /// Your workspace's name and color, for the ready-made screens.
    public func profile() async throws -> Profile {
        let ws = try await call("me")["workspace"] as? [String: Any]
        return Profile(team: ws?["name"] as? String ?? "", accent: ws?["accent"] as? String, voice: ws?["voice"] as? Bool ?? false)
    }

    /// The customer's own requests, newest first.
    public func myRequests() async throws -> [MyRequest] {
        let items = try await call("items")["items"] as? [[String: Any]] ?? []
        let seen = loadSeen()
        // A reply from long before the customer first opened it here is not news.
        let news = Self.iso(now().addingTimeInterval(-14 * 24 * 3600))
        return items.map {
            let id = $0["short_id"] as? String ?? ""
            let last = $0["last_vendor_reply_at"] as? String
            return MyRequest(shortId: id, title: $0["title"] as? String ?? "",
                             status: $0["status"] as? String ?? "", turn: $0["turn"] as? String,
                             updatedAt: $0["updated_at"] as? String ?? "",
                             type: ($0["type"] as? String).flatMap(FeedbackType.init(rawValue:)),
                             merged: $0["merged"] as? Bool ?? false, lastTeamReplyAt: last,
                             unread: last.map { $0 > (seen[id] ?? news) } ?? false)
        }
    }

    /// Requests your team answered since the customer last opened them here.
    public func unreadCount() async throws -> Int { try await myRequests().filter(\.unread).count }

    /// One request with its messages. Opening it marks your team's replies as read.
    public func thread(_ shortId: String) async throws -> FeedbackThread {
        let j = try await call("items/\(Self.pathPart(shortId))")
        let item = j["item"] as? [String: Any] ?? [:]
        let messages = (j["messages"] as? [[String: Any]] ?? []).map { m in
            ThreadMessage(id: m["id"] as? String ?? "", fromTeam: m["kind"] as? String == "vendor",
                          author: m["author_name"] as? String ?? "", body: m["body"] as? String ?? "",
                          createdAt: m["created_at"] as? String ?? "",
                          files: (m["attachments"] as? [[String: Any]] ?? []).map { a in
                              ThreadFile(id: a["id"] as? String ?? "", name: a["filename"] as? String ?? "",
                                         mime: a["content_type"] as? String ?? "", size: a["size_bytes"] as? Int ?? 0,
                                         url: a["url"] as? String ?? "")
                          })
        }
        if let last = messages.last(where: \.fromTeam)?.createdAt {
            var seen = loadSeen()
            if last > (seen[shortId] ?? "") {
                seen[shortId] = last
                if let d = try? JSONEncoder().encode(seen) { seenStore.save(d) }
                changed()
            }
        }
        return FeedbackThread(shortId: item["short_id"] as? String ?? shortId, title: item["title"] as? String ?? "",
                              type: (item["type"] as? String).flatMap(FeedbackType.init(rawValue:)) ?? .idea,
                              status: item["status"] as? String ?? "", statusReason: item["status_reason"] as? String,
                              merged: item["merged"] as? Bool ?? false,
                              team: (j["workspace"] as? [String: Any])?["name"] as? String ?? "", messages: messages)
    }

    /// Answers on a request. Sent at once, not queued: on an error, keep the
    /// customer's text and let them try again.
    public func reply(_ shortId: String, body: String, files: [FileInput] = []) async throws {
        var ids: [String] = []
        for f in files.prefix(Self.maxFiles) {
            let q = QueuedFile(path: f.url.path, mime: f.mime, name: f.name)
            var up = try await uploadNow(q)
            if case .failure(let e) = up, e.outcome == .auth { token = nil; up = try await uploadNow(q) }
            switch up {
            case .success(let id): ids.append(id)
            case .failure(let e): throw e.error == "offline" ? CrumbError.offline : CrumbError.refused(e.error)
            }
        }
        var b: [String: Any] = ["body": String(body.trimmingCharacters(in: .whitespacesAndNewlines).prefix(20_000))]
        if !ids.isEmpty { b["attachment_ids"] = ids }
        _ = try await call("items/\(Self.pathPart(shortId))", body: b)
    }

    /// Turns a recording into a filled-in form for the customer to check. Crumb
    /// stores nothing. It can take over a minute. When it fails, send the
    /// recording with submitVoice() instead.
    public func voiceDraft(fileURL: URL, mime: String = "audio/mp4") async throws -> VoiceDraft {
        guard let bytes = FileManager.default.contents(atPath: fileURL.path) else { throw CrumbError.refused("file_unreadable") }
        var again = false
        while true {
            let (headers, who) = try await auth()
            var r = multipart("voice-drafts", bytes, QueuedFile(path: "", mime: mime, name: "voice-note.\(Self.ext(mime))"), headers, who)
            r.timeoutInterval = 100
            let res: HTTPResult
            do { res = try await transport.send(r) } catch { throw error is CancellationError ? error : CrumbError.offline }
            if res.status == 401, !again, case .token = identity { token = nil; again = true; continue }
            let j = (try? JSONSerialization.jsonObject(with: res.body)) as? [String: Any]
            guard (200..<300).contains(res.status) else {
                if let code = j?["error"] as? String { throw CrumbError.refused(code) }
                throw CrumbError.http(res.status)
            }
            return VoiceDraft(type: (j?["type"] as? String).flatMap(FeedbackType.init(rawValue:)),
                              title: j?["title"] as? String ?? "", body: j?["body"] as? String ?? "")
        }
    }

    /// Push notifications when your team replies. `token` is this phone's
    /// Firebase Cloud Messaging token. Call it after identify(), at each start
    /// and when Firebase hands out a new token.
    public func registerPush(_ token: String) async throws {
        var b: [String: Any] = ["token": token, "platform": context.platform ?? "ios"]
        if let l = context.locale { b["locale"] = String(l.prefix(16)) }
        _ = try await call("devices", body: b)
    }

    /// Call it at sign-out, before identify(nil).
    public func unregisterPush(_ token: String) async throws {
        _ = try await call("devices", body: ["token": token], method: "DELETE")
    }

    private func uploadNow(_ f: QueuedFile) async throws -> Result<String, Stop> {
        let (headers, who) = try await auth()
        return await upload(f, headers, who)
    }

    private func loadSeen() -> [String: String] {
        seenStore.load().flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
    }

    private static func pathPart(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_"))) ?? s
    }

    // One call as the customer: a fresh token once on 401.
    private func call(_ path: String, body: [String: Any]? = nil, method: String = "POST") async throws -> [String: Any] {
        var again = false
        while true {
            let (headers, who) = try await auth()
            var comps = URLComponents(string: "\(base)/api/v1/\(path)")!
            if body == nil {
                let q = [who["workspace_slug"].map { URLQueryItem(name: "workspace", value: $0) },
                         who["account_user_email"].map { URLQueryItem(name: "email", value: $0) }].compactMap { $0 }
                if !q.isEmpty { comps.queryItems = q }
            }
            var r = URLRequest(url: comps.url!)
            headers.forEach { r.setValue($1, forHTTPHeaderField: $0) }
            if let body {
                r.httpMethod = method
                r.setValue("application/json", forHTTPHeaderField: "Content-Type")
                r.httpBody = try JSONSerialization.data(withJSONObject: body.merging(who) { a, _ in a })
            }
            let res: HTTPResult
            do { res = try await transport.send(r) } catch { throw CrumbError.offline }
            if res.status == 401, !again, case .token = identity { token = nil; again = true; continue }
            let json = (try? JSONSerialization.jsonObject(with: res.body)) as? [String: Any]
            guard (200..<300).contains(res.status) else {
                if let code = json?["error"] as? String { throw CrumbError.refused(code) }
                throw CrumbError.http(res.status)
            }
            return json ?? [:]
        }
    }

    public static func backoff(_ tries: Int) -> TimeInterval {
        min(5 * pow(2, Double(max(0, tries - 1))), 30 * 60)
    }

    // MARK: internals

    private enum Outcome { case sent, retry, drop, auth, skip }

    private func send(_ item: Queued) async -> Outcome {
        let headers: [String: String]
        let who: [String: String]
        do { (headers, who) = try await auth() } catch { return .auth }
        guard mine(item) else { return .skip } // the token just told us who this is
        var item = item
        var ids: [String] = []
        if item.kind == "voice" {
            if item.attachmentId == nil {
                let mime = item.mime ?? "audio/mp4"
                switch await upload(QueuedFile(path: item.filePath ?? "", mime: mime, name: "voice-note.\(Self.ext(mime))"), headers, who) {
                case .success(let id):
                    item.attachmentId = id
                    update(item)
                case .failure(let stop):
                    return stop.outcome == .drop ? drop(item, stop.error) : stop.outcome
                }
            }
            ids.append(item.attachmentId!)
        }
        for f in item.files ?? [] {
            if let id = f.attachmentId { ids.append(id); continue }
            let i = item.files!.firstIndex(of: f)!
            switch await upload(f, headers, who) {
            case .success(let id):
                item.files![i].attachmentId = id
                ids.append(id)
            case .failure(let stop):
                // A picture that is gone or refused must not cost the customer their words.
                guard stop.outcome == .drop else { return stop.outcome }
                item.files!.remove(at: i)
                removeCopy(f.path)
            }
            update(item)
        }
        let reaction = item.kind == "reaction"
        var body: [String: Any] = who
        if reaction {
            body["target"] = item.target ?? item.title
            body["reaction"] = item.reaction ?? "up"
            if let b = item.body { body["comment"] = b }
        } else {
            if let t = item.type { body["type"] = t.rawValue }
            body["title"] = item.title
            if let b = item.body { body["body"] = b }
        }
        if item.kind == "voice" { body["voice"] = true }
        if !ids.isEmpty { body["attachment_ids"] = ids }
        body["client_ref"] = item.ref
        var ctx: [String: Any] = ["written_at": item.writtenAt]
        if let v = context.platform { ctx["platform"] = v }
        if let v = context.os { ctx["os"] = v }
        if let v = context.device { ctx["device"] = v }
        if let v = context.appVersion { ctx["app_version"] = v }
        if let v = context.channel { ctx["channel"] = v }
        if let v = context.locale { ctx["locale"] = v }
        body["context"] = ctx

        var r = URLRequest(url: URL(string: "\(base)/api/v1/\(reaction ? "reactions" : "items")")!)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        headers.forEach { r.setValue($1, forHTTPHeaderField: $0) }
        r.httpBody = try? JSONSerialization.data(withJSONObject: body)

        let res: HTTPResult
        do { res = try await transport.send(r) } catch { return .retry }
        let json = (try? JSONSerialization.jsonObject(with: res.body)) as? [String: Any]
        if (200..<300).contains(res.status) {
            remove(item.ref)
            forget(item)
            onSent?(item.ref, json?["short_id"] as? String ?? "")
            return .sent
        }
        if res.status == 401 { return .auth }
        if res.status == 408 || res.status == 429 || res.status >= 500 { return .retry }
        // An older self-hosted Crumb wants a type on a voice note too.
        if item.kind == "voice" && item.type == nil && res.status == 400 {
            item.type = .idea
            update(item)
            return await send(item)
        }
        return drop(item, json?["error"] as? String ?? "http_\(res.status)")
    }

    private func drop(_ item: Queued, _ error: String) -> Outcome {
        refused[item.ref] = error
        remove(item.ref)
        forget(item)
        onDropped?(item.ref, error)
        return .drop
    }

    private func update(_ item: Queued) {
        if let i = queue?.firstIndex(where: { $0.ref == item.ref }) { queue![i] = item }
        save()
    }

    private struct Stop: Error { let outcome: Outcome; let error: String }

    // One file, as multipart/form-data. Its id is saved on the queued report,
    // so a retry after this point does not upload it again.
    private func upload(_ f: QueuedFile, _ headers: [String: String], _ who: [String: String]) async -> Result<String, Stop> {
        guard let bytes = FileManager.default.contents(atPath: f.path) else {
            return .failure(Stop(outcome: .drop, error: "file_unreadable"))
        }
        let r = multipart("uploads", bytes, f, headers, who)
        let res: HTTPResult
        do { res = try await transport.send(r) } catch { return .failure(Stop(outcome: .retry, error: "offline")) }
        let json = (try? JSONSerialization.jsonObject(with: res.body)) as? [String: Any]
        let error = json?["error"] as? String ?? "http_\(res.status)"
        if (200..<300).contains(res.status) {
            guard let id = json?["id"] as? String else { return .failure(Stop(outcome: .retry, error: "no_id")) }
            return .success(id)
        }
        if res.status == 401 { return .failure(Stop(outcome: .auth, error: error)) }
        if res.status == 408 || res.status == 429 || res.status >= 500 { return .failure(Stop(outcome: .retry, error: error)) }
        return .failure(Stop(outcome: .drop, error: error))
    }

    private func multipart(_ path: String, _ bytes: Data, _ f: QueuedFile, _ headers: [String: String], _ who: [String: String]) -> URLRequest {
        let boundary = "crumb\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
        var data = Data()
        func line(_ s: String) { data.append(Data((s + "\r\n").utf8)) }
        for (k, v) in who.sorted(by: { $0.key < $1.key }) {
            line("--\(boundary)"); line("Content-Disposition: form-data; name=\"\(k)\""); line(""); line(v)
        }
        let name = f.name.filter { $0 != "\"" && !$0.isNewline }
        line("--\(boundary)")
        line("Content-Disposition: form-data; name=\"file\"; filename=\"\(name)\"")
        line("Content-Type: \(f.mime)")
        line("")
        data.append(bytes)
        line("")
        line("--\(boundary)--")
        var r = URLRequest(url: URL(string: "\(base)/api/v1/\(path)")!)
        r.httpMethod = "POST"
        r.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        headers.forEach { r.setValue($1, forHTTPHeaderField: $0) }
        r.httpBody = data
        return r
    }

    // The SDK's own copies go once the report is done with.
    private func forget(_ item: Queued) {
        if let path = item.filePath { removeCopy(path) }
        item.files?.forEach { removeCopy($0.path) }
    }

    private func removeCopy(_ path: String) {
        guard let dir = voiceDir,
              URL(fileURLWithPath: path).deletingLastPathComponent().standardizedFileURL.path == dir.standardizedFileURL.path
        else { return }
        try? FileManager.default.removeItem(atPath: path)
    }

    static func newRef() -> String { UUID().uuidString.lowercased() }

    static func ext(_ mime: String) -> String {
        switch mime.split(separator: "/").last.map(String.init)?.replacingOccurrences(of: "x-", with: "") ?? "" {
        case "mpeg": return "mp3"
        case "wav", "ogg", "webm", "aac": return mime.split(separator: "/").last.map(String.init)!.replacingOccurrences(of: "x-", with: "")
        default: return "m4a"
        }
    }

    private func auth() async throws -> ([String: String], [String: String]) {
        guard let id = identity else { throw CrumbError.notIdentified }
        switch id {
        case .token(let provider):
            if let t = token { return (["Authorization": "Bearer \(t)"], [:]) }
            let mark = identityNumber
            let t = try await provider()
            // Another person signed in while the app fetched this token.
            guard mark == identityNumber else { throw CrumbError.notIdentified }
            token = t
            if owner == nil { owner = Self.subject(t) }
            return (["Authorization": "Bearer \(t)"], [:])
        case .email(let email, let name, let company):
            var who = ["account_user_email": email]
            if let w = workspace { who["workspace_slug"] = w }
            if let n = name { who["account_user_name"] = n }
            if let c = company { who["account_name"] = c }
            return ([:], who)
        }
    }

    private func schedule() {
        timer?.cancel()
        guard let next = load().map(\.nextAt).min() else { return }
        let wait = next - now().timeIntervalSince1970
        guard wait > 0 else { return }
        timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            if Task.isCancelled { return }
            await self?.flush()
        }
    }

    private func load() -> [Queued] {
        if let q = queue { return q }
        let q = store.load().flatMap { try? JSONDecoder().decode([Queued].self, from: $0) } ?? []
        queue = q
        return q
    }

    private func remove(_ ref: String) { queue?.removeAll { $0.ref == ref } }

    private func save() {
        if let d = try? JSONEncoder().encode(load()) { store.save(d) }
        changed()
    }

    /// The `sub` of a widget token, read without checking it (Crumb checks it).
    static func subject(_ jwt: String) -> String? {
        let parts = jwt.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count > 1 else { return nil }
        var b64 = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64 += "=" }
        guard let d = Data(base64Encoded: b64) else { return nil }
        return (try? JSONSerialization.jsonObject(with: d) as? [String: Any])?["sub"] as? String
    }

    static func iso(_ d: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: d)
    }

    static func date(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s)
    }
}

public enum CrumbError: Error, Equatable {
    case notIdentified
    case offline
    /// Crumb's own error code, such as "submitter_blocked".
    case refused(String)
    case http(Int)
}
