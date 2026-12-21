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
        r.timeoutInterval = 15
        r.setValue("CrumbiOS/0.1.0", forHTTPHeaderField: "User-Agent")
        // dataTask, not data(for:): the same code on iOS 15 and on Linux (CI).
        return try await withCheckedThrowingContinuation { cont in
            URLSession.shared.dataTask(with: r) { data, response, error in
                if let error { return cont.resume(throwing: error) }
                cont.resume(returning: HTTPResult(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data ?? Data()))
            }.resume()
        }
    }
}

struct Queued: Codable, Equatable {
    let ref: String
    var kind: String? = "report" // report | reaction | voice (older queues: none)
    let type: FeedbackType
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
}

public actor Crumb {
    public static let maxQueue = 100
    public static let maxAge: TimeInterval = 30 * 24 * 3600

    private let base: String
    private let store: QueueStore
    private let transport: Transport
    private let workspace: String?
    private let now: @Sendable () -> Date
    private let voiceDir: URL?
    public private(set) var context: DeviceContext
    private var identity: Identity?
    private var token: String?
    private var queue: [Queued]?
    private var timer: Task<Void, Never>?

    public var onSent: (@Sendable (_ ref: String, _ shortId: String) -> Void)?
    public var onDropped: (@Sendable (_ ref: String, _ error: String) -> Void)?

    public init(baseURL: String, store: QueueStore = FileStore.appSupport(), context: DeviceContext = DeviceContext(),
                workspace: String? = nil, transport: Transport = URLSessionTransport(),
                now: @escaping @Sendable () -> Date = { Date() }, voiceDir: URL? = nil) {
        var b = baseURL
        while b.hasSuffix("/") { b.removeLast() }
        self.base = b
        self.store = store
        self.context = context
        self.workspace = workspace
        self.transport = transport
        self.now = now
        self.voiceDir = voiceDir
    }

    public func identify(_ identity: Identity?) async {
        self.identity = identity
        token = nil
        await flush()
    }

    public func setContext(_ ctx: DeviceContext) { context = ctx }
    public func setOnSent(_ f: (@Sendable (String, String) -> Void)?) { onSent = f }
    public func setOnDropped(_ f: (@Sendable (String, String) -> Void)?) { onDropped = f }

    /// Saves the report, then tries to send what waits. Returns the report's ref once saved.
    @discardableResult
    public func submit(_ type: FeedbackType, title: String, body: String? = nil) async -> String {
        let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
        precondition(!clean.isEmpty, "Crumb: title is empty")
        return await enqueue(Queued(ref: Self.newRef(), kind: "report", type: type, title: String(clean.prefix(300)),
                                    body: body.map { String($0.prefix(20_000)) }, writtenAt: Self.iso(now()), tries: 0, nextAt: 0))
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
    @discardableResult
    public func submitVoice(fileURL: URL, mime: String = "audio/mp4", type: FeedbackType = .idea, title: String = "Voice note") async throws -> String {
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
        return await enqueue(Queued(ref: ref, kind: "voice", type: type, title: String((t.isEmpty ? "Voice note" : t).prefix(300)),
                                    body: nil, writtenAt: Self.iso(now()), tries: 0, nextAt: 0, filePath: path, mime: mime))
    }

    private func enqueue(_ item: Queued) async -> String {
        var q = load()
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
            var out = await send(item)
            if out == .auth, case .token = id { token = nil; out = await send(item) }
            if out == .sent || out == .drop { continue }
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

    /// The customer's own requests, newest first.
    public func myRequests() async throws -> [MyRequest] {
        var (headers, who) = try await auth()
        var comps = URLComponents(string: "\(base)/api/v1/items")!
        comps.queryItems = [
            who["workspace_slug"].map { URLQueryItem(name: "workspace", value: $0) },
            who["account_user_email"].map { URLQueryItem(name: "email", value: $0) },
        ].compactMap { $0 }
        if comps.queryItems?.isEmpty == true { comps.queryItems = nil }
        func get() async throws -> HTTPResult {
            var r = URLRequest(url: comps.url!)
            headers.forEach { r.setValue($1, forHTTPHeaderField: $0) }
            return try await transport.send(r)
        }
        var res = try await get()
        if res.status == 401, case .token = identity {
            token = nil
            (headers, who) = try await auth()
            res = try await get()
        }
        guard (200..<300).contains(res.status) else { throw CrumbError.http(res.status) }
        let obj = try JSONSerialization.jsonObject(with: res.body) as? [String: Any]
        let items = obj?["items"] as? [[String: Any]] ?? []
        return items.map {
            MyRequest(shortId: $0["short_id"] as? String ?? "", title: $0["title"] as? String ?? "",
                      status: $0["status"] as? String ?? "", turn: $0["turn"] as? String,
                      updatedAt: $0["updated_at"] as? String ?? "")
        }
    }

    public static func backoff(_ tries: Int) -> TimeInterval {
        min(5 * pow(2, Double(max(0, tries - 1))), 30 * 60)
    }

    // MARK: internals

    private enum Outcome { case sent, retry, drop, auth }

    private func send(_ item: Queued) async -> Outcome {
        let headers: [String: String]
        let who: [String: String]
        do { (headers, who) = try await auth() } catch { return .auth }
        var item = item
        if item.kind == "voice" && item.attachmentId == nil {
            switch await upload(item, headers, who) {
            case .success(let id):
                item.attachmentId = id
                if var q = queue, let i = q.firstIndex(where: { $0.ref == item.ref }) { q[i].attachmentId = id; queue = q }
                save()
            case .failure(let out):
                return out.outcome
            }
        }
        let reaction = item.kind == "reaction"
        var body: [String: Any] = who
        if reaction {
            body["target"] = item.target ?? item.title
            body["reaction"] = item.reaction ?? "up"
            if let b = item.body { body["comment"] = b }
        } else {
            body["type"] = item.type.rawValue
            body["title"] = item.title
            if let b = item.body { body["body"] = b }
        }
        if item.kind == "voice", let id = item.attachmentId {
            body["voice"] = true
            body["attachment_ids"] = [id]
        }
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
        remove(item.ref)
        forget(item)
        onDropped?(item.ref, json?["error"] as? String ?? "http_\(res.status)")
        return .drop
    }

    private struct Stop: Error { let outcome: Outcome }

    // Voice: the audio first, as multipart/form-data.
    private func upload(_ item: Queued, _ headers: [String: String], _ who: [String: String]) async -> Result<String, Stop> {
        let mime = item.mime ?? "audio/mp4"
        guard let path = item.filePath, let audio = FileManager.default.contents(atPath: path) else {
            remove(item.ref)
            onDropped?(item.ref, "file_unreadable")
            return .failure(Stop(outcome: .drop))
        }
        let boundary = "crumb\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
        var data = Data()
        func line(_ s: String) { data.append(Data((s + "\r\n").utf8)) }
        for (k, v) in who.sorted(by: { $0.key < $1.key }) {
            line("--\(boundary)"); line("Content-Disposition: form-data; name=\"\(k)\""); line(""); line(v)
        }
        line("--\(boundary)")
        line("Content-Disposition: form-data; name=\"file\"; filename=\"voice-note.\(Self.ext(mime))\"")
        line("Content-Type: \(mime)")
        line("")
        data.append(audio)
        line("")
        line("--\(boundary)--")
        var r = URLRequest(url: URL(string: "\(base)/api/v1/uploads")!)
        r.httpMethod = "POST"
        r.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        headers.forEach { r.setValue($1, forHTTPHeaderField: $0) }
        r.httpBody = data
        let res: HTTPResult
        do { res = try await transport.send(r) } catch { return .failure(Stop(outcome: .retry)) }
        let json = (try? JSONSerialization.jsonObject(with: res.body)) as? [String: Any]
        if (200..<300).contains(res.status) {
            guard let id = json?["id"] as? String else { return .failure(Stop(outcome: .retry)) }
            return .success(id)
        }
        if res.status == 401 { return .failure(Stop(outcome: .auth)) }
        if res.status == 408 || res.status == 429 || res.status >= 500 { return .failure(Stop(outcome: .retry)) }
        remove(item.ref)
        forget(item)
        onDropped?(item.ref, json?["error"] as? String ?? "http_\(res.status)")
        return .failure(Stop(outcome: .drop))
    }

    // The SDK's own copy of a voice note goes once the note is done with.
    private func forget(_ item: Queued) {
        guard let dir = voiceDir, let path = item.filePath,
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
            if token == nil { token = try await provider() }
            return (["Authorization": "Bearer \(token!)"], [:])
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
    case http(Int)
}
