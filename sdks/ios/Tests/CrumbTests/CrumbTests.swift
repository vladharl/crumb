import XCTest
@testable import Crumb
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class FakeTransport: Transport, @unchecked Sendable {
    private let lock = NSLock()
    private(set) var requests: [URLRequest] = []
    let respond: @Sendable (URLRequest, Int) throws -> HTTPResult
    init(_ respond: @escaping @Sendable (URLRequest, Int) throws -> HTTPResult) { self.respond = respond }
    func send(_ request: URLRequest) async throws -> HTTPResult {
        lock.lock(); requests.append(request); let n = requests.count; lock.unlock()
        return try respond(request, n)
    }
    func body(_ i: Int) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: requests[i].httpBody ?? Data())) as? [String: Any] ?? [:]
    }
}

struct Offline: Error {}
func ok(_ json: String = "{}", _ status: Int = 201) -> HTTPResult { HTTPResult(status: status, body: Data(json.utf8)) }

final class Clock: @unchecked Sendable {
    var t: Date
    init(_ t: Date) { self.t = t }
}

final class CrumbTests: XCTestCase {
    func testKeepsReportOfflineAndResendsSameRef() async {
        let clock = Clock(Date(timeIntervalSince1970: 1_766_300_400))
        let tr = FakeTransport { _, n in if n == 1 { throw Offline() }; return ok(#"{"short_id":"FB-7"}"#) }
        let c = Crumb(baseURL: "https://c.test/", store: MemoryStore(),
                      context: DeviceContext(platform: "ios", os: "iOS 26.1", device: "iPhone17,1", appVersion: "4.2.1"),
                      transport: tr, now: { clock.t })
        await c.identify(.token { "tok" })
        let ref = await c.submit(.bug, title: "  Checkout spins ")
        let waiting = await c.pending()
        XCTAssertEqual(waiting, 1)
        let notDue = await c.flush()
        XCTAssertEqual(notDue, 1)
        XCTAssertEqual(tr.requests.count, 1)
        let left = await c.flush(force: true)
        XCTAssertEqual(left, 0)
        XCTAssertEqual(tr.body(0)["client_ref"] as? String, ref)
        XCTAssertEqual(tr.body(1)["client_ref"] as? String, ref)
        XCTAssertEqual(tr.body(1)["title"] as? String, "Checkout spins")
        let ctx = tr.body(1)["context"] as? [String: Any]
        XCTAssertEqual(ctx?["os"] as? String, "iOS 26.1")
        XCTAssertEqual(ctx?["written_at"] as? String, "2025-12-21T07:00:00.000Z")
        XCTAssertEqual(tr.requests[1].value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        XCTAssertEqual(tr.requests[1].url?.absoluteString, "https://c.test/api/v1/items")
    }

    func testRefreshesTokenOnceOn401() async {
        let tokens = TokenList(["old", "new"])
        let tr = FakeTransport { r, _ in
            r.value(forHTTPHeaderField: "Authorization") == "Bearer old" ? ok(#"{"error":"token_expired"}"#, 401) : ok()
        }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr)
        await c.identify(.token { tokens.next() })
        await c.submit(.idea, title: "Dark mode")
        let left = await c.pending()
        XCTAssertEqual(left, 0)
        XCTAssertEqual(tr.requests.count, 2)
    }

    func testDropsWhatCanNeverBeAccepted() async {
        let tr = FakeTransport { _, n in n == 1 ? ok(#"{"error":"submitter_blocked"}"#, 403) : ok() }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr)
        await c.submit(.bug, title: "one")
        await c.submit(.bug, title: "two")
        await c.identify(.token { "t" })
        let left = await c.pending()
        XCTAssertEqual(left, 0)
        XCTAssertEqual(tr.requests.count, 2)
    }

    func testSurvivesRestartAndCapsQueue() async {
        let store = MemoryStore()
        let off = FakeTransport { _, _ in throw Offline() }
        let a = Crumb(baseURL: "https://c.test", store: store, workspace: "southbeam", transport: off)
        await a.identify(.email("maya@acme.test", company: "Acme"))
        for i in 0..<(Crumb.maxQueue + 3) { await a.submit(.idea, title: "t\(i)") }
        let waiting = await a.pending()
        XCTAssertEqual(waiting, Crumb.maxQueue)
        XCTAssertEqual(off.body(0)["workspace_slug"] as? String, "southbeam")
        XCTAssertEqual(off.body(0)["account_user_email"] as? String, "maya@acme.test")

        let on = FakeTransport { _, _ in ok() }
        let b = Crumb(baseURL: "https://c.test", store: store, workspace: "southbeam", transport: on)
        await b.identify(.email("maya@acme.test"))
        let left = await b.flush(force: true)
        XCTAssertEqual(left, 0)
        XCTAssertEqual(on.body(0)["title"] as? String, "t3")
    }

    func testSendsReactionToReactions() async {
        let tr = FakeTransport { _, _ in ok(#"{"id":"sig"}"#) }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr)
        await c.identify(.token { "t" })
        await c.react(" Checkout ", up: false, comment: "Too many steps")
        XCTAssertEqual(tr.requests[0].url?.absoluteString, "https://c.test/api/v1/reactions")
        XCTAssertEqual(tr.body(0)["target"] as? String, "Checkout")
        XCTAssertEqual(tr.body(0)["reaction"] as? String, "down")
        XCTAssertEqual(tr.body(0)["comment"] as? String, "Too many steps")
        let left = await c.pending()
        XCTAssertEqual(left, 0)
    }

    func testUploadsVoiceOnceThenFilesItAndCleansUp() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crumb-voice-\(UUID())")
        let rec = FileManager.default.temporaryDirectory.appendingPathComponent("rec-\(UUID()).m4a")
        try Data([1, 2, 3]).write(to: rec)
        let filed = Counter()
        let tr = FakeTransport { r, _ in
            if r.url!.path.hasSuffix("/uploads") { return ok(#"{"id":"11111111-2222-4333-8444-555555555555"}"#) }
            return filed.next() == 1 ? ok("{}", 502) : ok(#"{"short_id":"FB-9"}"#)
        }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr, voiceDir: dir)
        await c.identify(.token { "t" })
        try await c.submitVoice(fileURL: rec)
        try FileManager.default.removeItem(at: rec) // the app may drop its own file at once
        let left = await c.flush(force: true)
        XCTAssertEqual(left, 0)
        XCTAssertEqual(tr.requests.map { $0.url!.path }, ["/api/v1/uploads", "/api/v1/items", "/api/v1/items"])
        XCTAssertTrue(tr.requests[0].value(forHTTPHeaderField: "Content-Type")!.hasPrefix("multipart/form-data; boundary="))
        let upload = String(decoding: tr.requests[0].httpBody!, as: UTF8.self)
        XCTAssertTrue(upload.contains(#"filename="voice-note.m4a""#))
        XCTAssertTrue(upload.contains("Content-Type: audio/mp4"))
        XCTAssertEqual(tr.body(2)["voice"] as? Bool, true)
        XCTAssertEqual(tr.body(2)["attachment_ids"] as? [String], ["11111111-2222-4333-8444-555555555555"])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path).count, 0)
    }

    private func jwt(_ sub: String) -> String {
        "h." + Data(#"{"sub":"\#(sub)"}"#.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "") + ".s"
    }

    func testUploadsPicturesAndKeepsTheWordsWhenOneIsRefused() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crumb-files-\(UUID())")
        let pic = FileManager.default.temporaryDirectory.appendingPathComponent("pic-\(UUID()).jpg")
        try Data([1, 2, 3]).write(to: pic)
        let filed = Counter()
        let tr = FakeTransport { r, n in
            if r.url!.path.hasSuffix("/uploads") { return n == 1 ? ok(#"{"error":"file_too_large"}"#, 413) : ok(#"{"id":"att-2"}"#) }
            return filed.next() == 1 ? ok("{}", 503) : ok(#"{"short_id":"FB-1"}"#)
        }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr, voiceDir: dir)
        await c.identify(.token { "t" })
        await c.submit(.bug, title: "x", files: [FileInput(url: pic), FileInput(url: pic, mime: "image/png")])
        try FileManager.default.removeItem(at: pic)
        let left = await c.flush(force: true)
        XCTAssertEqual(left, 0)
        XCTAssertEqual(tr.requests.map { $0.url!.lastPathComponent }, ["uploads", "uploads", "items", "items"])
        XCTAssertEqual(tr.body(3)["attachment_ids"] as? [String], ["att-2"])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path).count, 0)
    }

    func testVoiceWithoutTypeFallsBackToIdea() async throws {
        let rec = FileManager.default.temporaryDirectory.appendingPathComponent("rec-\(UUID()).m4a")
        try Data([1]).write(to: rec)
        let filed = Counter()
        let tr = FakeTransport { r, _ in
            if r.url!.path.hasSuffix("/uploads") { return ok(#"{"id":"a"}"#) }
            return filed.next() == 1 ? ok(#"{"error":"invalid_type"}"#, 400) : ok()
        }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr)
        await c.identify(.token { "t" })
        try await c.submitVoice(fileURL: rec)
        XCTAssertNil(tr.body(1)["type"])
        XCTAssertEqual(tr.body(2)["type"] as? String, "idea")
        let left = await c.pending()
        XCTAssertEqual(left, 0)
    }

    func testNeverSendsOnePersonsReportAsTheNext() async {
        let tr = FakeTransport { _, n in if n == 1 { throw Offline() }; return ok() }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr)
        let ana = jwt("ana@a.test"), bo = jwt("bo@b.test")
        await c.identify(.token { ana }, user: "ana@a.test")
        await c.submit(.bug, title: "from Ana")
        await c.identify(.token { bo })
        await c.flush(force: true)
        XCTAssertEqual(tr.requests.count, 1)
        let hidden = await c.waiting()
        XCTAssertEqual(hidden, [])
        await c.identify(.token { ana })
        let left = await c.flush(force: true)
        XCTAssertEqual(left, 0)
        XCTAssertEqual(tr.requests.count, 2)
    }

    func testReadsAThreadMarksItReadAndReplies() async throws {
        let at = "2026-12-24T10:00:00.000Z"
        let tr = FakeTransport { r, _ in
            if r.url!.path.hasSuffix("/items") { return ok(#"{"items":[{"short_id":"FB-1","title":"x","status":"open","updated_at":"\#(at)","last_vendor_reply_at":"\#(at)"}]}"#, 200) }
            if r.httpMethod == "POST" { return ok(#"{"id":"r"}"#) }
            return ok(#"{"item":{"short_id":"FB-1","title":"x","type":"bug","status":"open"},"workspace":{"name":"Acme"},"messages":[{"id":"m","kind":"vendor","author_name":"Lina","body":"Hi","created_at":"\#(at)","attachments":[{"id":"a","filename":"p.png","content_type":"image/png","size_bytes":3,"url":"https://c.test/p"}]}]}"#, 200)
        }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr)
        await c.identify(.token { "t" })
        let before = try await c.unreadCount()
        XCTAssertEqual(before, 1)
        let t = try await c.thread("FB-1")
        XCTAssertEqual(t.team, "Acme")
        XCTAssertEqual(t.messages.first?.files.first?.name, "p.png")
        XCTAssertTrue(t.messages[0].fromTeam)
        let after = try await c.unreadCount()
        XCTAssertEqual(after, 0)
        try await c.reply("FB-1", body: " Thanks ")
        XCTAssertEqual(tr.body(tr.requests.count - 1)["body"] as? String, "Thanks")
    }

    func testTurnsARecordingIntoADraftOrSaysWhy() async throws {
        let rec = FileManager.default.temporaryDirectory.appendingPathComponent("rec-\(UUID()).m4a")
        try Data([1]).write(to: rec)
        let tr = FakeTransport { _, n in
            n == 1 ? ok(#"{"type":null,"title":"Export fails","body":"On big files."}"#, 200) : ok(#"{"error":"no_speech"}"#, 422)
        }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr)
        await c.identify(.token { "t" })
        let d = try await c.voiceDraft(fileURL: rec)
        XCTAssertEqual(d, VoiceDraft(type: nil, title: "Export fails", body: "On big files."))
        XCTAssertEqual(tr.requests[0].url?.lastPathComponent, "voice-drafts")
        do { _ = try await c.voiceDraft(fileURL: rec); XCTFail("should throw") }
        catch { XCTAssertEqual(error as? CrumbError, .refused("no_speech")) }
    }

    func testReplySaysWhyItFailed() async {
        let tr = FakeTransport { _, _ in ok(#"{"error":"submitter_blocked"}"#, 403) }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr)
        await c.identify(.token { "t" })
        do { try await c.reply("FB-1", body: "x"); XCTFail("should throw") }
        catch { XCTAssertEqual(error as? CrumbError, .refused("submitter_blocked")) }
    }

    // Against a running Crumb: CRUMB_TEST_URL + CRUMB_TEST_TOKEN.
    func testLiveRoundTrip() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let url = env["CRUMB_TEST_URL"], let tok = env["CRUMB_TEST_TOKEN"], !url.isEmpty, !tok.isEmpty else { return }
        let c = Crumb(baseURL: url, store: MemoryStore(),
                      context: DeviceContext(platform: "ios", os: "iOS 26.1", device: "iPhone17,1", appVersion: "4.2.1", locale: "en-US"))
        let sent = SentBox()
        await c.setOnSent { _, id in sent.add(id) }
        await c.identify(.token { tok })
        await c.submit(.idea, title: "Let hosts mark a table as VIP from the floor plan")
        let left = await c.flush(force: true)
        XCTAssertEqual(left, 0)
        XCTAssertEqual(sent.ids.count, 1)
        let mine = try await c.myRequests()
        XCTAssertTrue(mine.contains { $0.shortId == sent.ids.first })
        await c.react("Floor plan", up: true, comment: nil)
        if let audio = env["CRUMB_TEST_AUDIO"], !audio.isEmpty {
            try await c.submitVoice(fileURL: URL(fileURLWithPath: audio), type: .bug)
        }
        let rest = await c.flush(force: true)
        XCTAssertEqual(rest, 0)
        print("LIVE sent \(sent.ids)")
    }

    func testSaysWhatBecameOfAReport() async {
        let tr = FakeTransport { _, n in
            if n == 1 { return ok(#"{"error":"submitter_blocked"}"#, 403) }
            if n == 2 { return ok() }
            throw Offline()
        }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), transport: tr)
        await c.identify(.token { "t" })
        var states: [SubmitState] = []
        for t in ["one", "two", "three"] { let ref = await c.submit(.bug, title: t); states.append(await c.state(ref)) }
        XCTAssertEqual(states, [.refused("submitter_blocked"), .sent, .waiting])
    }

    func testPicksReadableColorsAndWords() {
        XCTAssertEqual(Look.of(accent: "#2F5BFF", dark: false).fill, 0x1D5540) // never picked
        XCTAssertEqual(Look.of(accent: "nonsense", dark: false).fill, 0x1D5540)
        XCTAssertEqual(Look.of(accent: "#112233", dark: false).onFill, 0xFFFFFF)
        XCTAssertEqual(Look.of(accent: "#FFD400", dark: false).onFill, 0x18211C)
        XCTAssertEqual(Look.of(accent: "#fff", dark: false).fill, Look.of(accent: "#fff", dark: false).ink)
        XCTAssertEqual(Words("pt-BR").tag, "pt")
        XCTAssertEqual(Words("fr_CA").tag, "fr-CA")
        XCTAssertEqual(Words("xx")["send"], "Send")
        let en = Set(CrumbStrings.table["en"]!.keys)
        XCTAssertTrue(CrumbStrings.table.values.allSatisfy { Set($0.keys) == en })
    }

    func testRegistersThePhoneForPush() async throws {
        let tr = FakeTransport { _, n in n == 1 ? ok("{}", 401) : ok(#"{"ok":true}"#, 200) }
        let c = Crumb(baseURL: "https://c.test", store: MemoryStore(), context: DeviceContext(platform: "ios", locale: "fr-CA"), transport: tr)
        await c.identify(.token { "tok" })
        try await c.registerPush("fcm-1")
        XCTAssertEqual(tr.body(1) as? [String: String], ["token": "fcm-1", "platform": "ios", "locale": "fr-CA"])
        try await c.unregisterPush("fcm-1")
        XCTAssertEqual(tr.requests[2].httpMethod, "DELETE")
        XCTAssertEqual(tr.requests[2].url?.path, "/api/v1/devices")
        XCTAssertEqual(tr.body(2) as? [String: String], ["token": "fcm-1"])
    }

    func testBackoff() {
        XCTAssertEqual([1, 2, 3, 20].map(Crumb.backoff), [5, 10, 20, 1800])
    }
}

final class TokenList: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [String]
    init(_ l: [String]) { list = l }
    func next() -> String { lock.lock(); defer { lock.unlock() }; return list.removeFirst() }
}

final class SentBox: @unchecked Sendable {
    private let lock = NSLock()
    private(set) var ids: [String] = []
    func add(_ id: String) { lock.lock(); ids.append(id); lock.unlock() }
}

final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    func next() -> Int { lock.lock(); defer { lock.unlock() }; n += 1; return n }
}
