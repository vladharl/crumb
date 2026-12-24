#if canImport(UIKit) && canImport(SwiftUI) && os(iOS)
import AVFoundation
import PhotosUI
import SwiftUI
import UIKit

enum Route: Equatable {
    case home, form
    case request(String)
}

struct Picture: Identifiable, Equatable {
    let id = UUID()
    let url: URL
    let image: UIImage
}

/// What the screens show and do. The views below only draw it.
@MainActor
final class ScreensModel: ObservableObject {
    enum Mic { case off, recording, working }

    let first: Route
    var close: () -> Void = {}
    var onDirty: (Bool) -> Void = { _ in }
    let words = CrumbUI.words
    private let crumb = Crumb.current

    @Published var route: Route
    @Published var voiceOn = CrumbUI.voice
    @Published var repaint = 0

    // Home
    @Published var requests: [MyRequest]?
    @Published var waiting: [WaitingReport] = []
    @Published var problem: String?
    @Published var notice: String?

    // Form. Kept while the customer looks at another screen.
    @Published var type: FeedbackType = .idea
    @Published var title = "" { didSet { dirty(); if !title.isEmpty, voice == nil { note = nil } } }
    @Published var details = "" { didSet { dirty() } }
    @Published var pictures: [Picture] = [] { didSet { dirty() } }
    @Published var voice: URL? { didSet { dirty() } }
    @Published var voiceLength: TimeInterval = 0
    @Published var note: String?
    @Published var mic: Mic = .off { didSet { dirty() } }
    @Published var busy = false
    @Published var recordStart = Date()
    @Published var shot: UIImage?
    private var recorder: AVAudioRecorder?
    private var limit: Task<Void, Never>?
    private var draft: Task<Void, Never>?

    // Conversation
    @Published var thread: FeedbackThread?
    @Published var reply = "" { didSet { dirty() } }
    @Published var replyPictures: [Picture] = [] { didSet { dirty() } }

    private var observers: [NSObjectProtocol] = []

    init(first: Route, shot: UIImage?) {
        self.first = first
        self.shot = shot
        route = first
        let c = NotificationCenter.default
        observers.append(c.addObserver(forName: Crumb.changedNote, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in await self?.loadWaiting() }
        })
        // Never record in the background.
        observers.append(c.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.stopRecording() }
        })
        Task { await start() }
    }

    func closed() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        cancelVoice()
        (pictures + replyPictures).forEach { try? FileManager.default.removeItem(at: $0.url) }
    }

    private func dirty() {
        onDirty(!title.isEmpty || !details.isEmpty || !pictures.isEmpty || voice != nil || mic != .off || !reply.isEmpty || !replyPictures.isEmpty)
    }

    private func start() async {
        if case .request(let id) = first { await loadThread(id) } else { await loadHome() }
        if let p = try? await crumb?.profile() {
            CrumbUI.remember(p)
            voiceOn = p.voice
            repaint += 1
        }
    }

    private func need() throws -> Crumb {
        guard let crumb else { throw CrumbError.notIdentified }
        return crumb
    }

    // MARK: moving

    func go(_ r: Route) {
        problem = nil
        if case .request(let id) = r {
            if thread?.shortId != id { thread = nil; reply = ""; replyPictures = [] }
            Task { await loadThread(id) }
        }
        if r == .form { notice = nil }
        route = r
        if r == .home { Task { await loadHome() } }
    }

    var atFirst: Bool { route == .home || (route == first) }

    func back() {
        if atFirst { close() } else {
            if mic != .off { cancelVoice() }
            go(.home)
        }
    }

    // MARK: home

    func loadHome() async {
        await loadWaiting()
        // Someone is looking: don't make them wait for the next try.
        if !waiting.isEmpty { Task { await crumb?.flush(force: true) } }
        do {
            requests = try await need().myRequests()
            problem = nil
        } catch { if route == .home { problem = words.error(error) } }
    }

    private func loadWaiting() async {
        guard let crumb else { return }
        let now = await crumb.waiting()
        guard now != waiting else { return }
        let sent = now.count < waiting.count
        waiting = now
        if sent, route == .home { requests = (try? await crumb.myRequests()) ?? requests }
    }

    // MARK: form

    func send() async {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let b = details.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty || voice != nil else { note = words["errNoTitle"]; return }
        note = nil
        busy = true
        defer { busy = false }
        do {
            let c = try need()
            let files = pictures.map { FileInput(url: $0.url) }
            let ref: String
            if let voice {
                // Nobody wrote anything: Crumb reads the type from the recording too.
                ref = try await c.submitVoice(fileURL: voice, type: t.isEmpty && b.isEmpty ? nil : type, title: t, body: b, files: files)
            } else {
                ref = await c.submit(type, title: t, body: b.isEmpty ? nil : b, files: files)
            }
            let state = await c.state(ref)
            if case .refused(let code) = state { note = words.error(CrumbError.refused(code)); return }
            pictures.forEach { try? FileManager.default.removeItem(at: $0.url) }
            removeVoice()
            pictures = []; title = ""; details = ""; type = .idea
            go(.home)
            notice = words[state == .sent ? "feedbackSent" : "savedOffline"]
        } catch { note = words.error(error) }
    }

    // MARK: voice note: record, let Crumb fill in the form, the customer checks and sends

    /// The app has to say why it uses the microphone (NSMicrophoneUsageDescription),
    /// or iOS stops it. The workspace must read recordings.
    var canRecord: Bool { voiceOn && voice == nil && Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") != nil }

    func record() async {
        let session = AVAudioSession.sharedInstance()
        let allowed = await withCheckedContinuation { c in session.requestRecordPermission { c.resume(returning: $0) } }
        guard allowed else { note = words["micDenied"]; return }
        guard mic == .off, voice == nil else { return }
        let url = Self.temp("m4a")
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.duckOthers, .defaultToSpeaker])
            try session.setActive(true)
            let r = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVNumberOfChannelsKey: 1, AVSampleRateKey: 44_100, AVEncoderBitRateKey: 48_000,
            ])
            guard r.record(forDuration: Crumb.maxVoice) else { throw CrumbError.refused("no_recording") }
            recorder = r
        } catch {
            endSession()
            note = words["errServer"]
            return
        }
        voice = url
        note = nil
        recordStart = Date()
        mic = .recording
        limit = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Crumb.maxVoice * 1_000_000_000))
            if !Task.isCancelled { self?.stopRecording() }
        }
    }

    func stopRecording() {
        guard mic == .recording, let url = voice else { return }
        limit?.cancel()
        recorder?.stop()
        recorder = nil
        endSession()
        voiceLength = min(Date().timeIntervalSince(recordStart), Crumb.maxVoice)
        guard voiceLength > 0.7 else { removeVoice(); mic = .off; return }
        mic = .working
        draft = Task { [weak self] in
            do {
                guard let c = try self?.need() else { return }
                let d = try await c.voiceDraft(fileURL: url)
                guard let self, !Task.isCancelled else { return }
                if let t = d.type { type = t }
                // What the customer already typed stays.
                if title.trimmingCharacters(in: .whitespaces).isEmpty { title = d.title }
                details = [details, d.body].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
                mic = .off
            } catch {
                guard let self, !Task.isCancelled else { return }
                // The recording stays attached and can go as it is.
                note = words["voiceKept"]
                mic = .off
            }
        }
    }

    func cancelVoice() {
        limit?.cancel()
        draft?.cancel()
        recorder?.stop()
        if recorder != nil { endSession() }
        recorder = nil
        removeVoice()
        mic = .off
    }

    func removeVoice() {
        if let voice { try? FileManager.default.removeItem(at: voice) }
        voice = nil
        note = nil
    }

    // Lets the customer's music go on.
    private func endSession() { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }

    // MARK: pictures

    func add(_ image: UIImage, toReply: Bool = false) {
        guard (toReply ? replyPictures : pictures).count < Crumb.maxFiles, let p = Self.shrink(image) else { return }
        if toReply { replyPictures.append(p) } else { pictures.append(p) }
    }

    func addShot() {
        guard let s = shot else { return }
        shot = nil
        add(s)
    }

    func remove(_ p: Picture) {
        try? FileManager.default.removeItem(at: p.url)
        pictures.removeAll { $0 == p }
        replyPictures.removeAll { $0 == p }
    }

    // At most 2000 px on the long side, upright, as a JPEG: well under Crumb's 10 MB.
    static func shrink(_ image: UIImage) -> Picture? {
        let px = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        guard px.width > 0, px.height > 0 else { return nil }
        let k = min(1, 2000 / max(px.width, px.height))
        let size = CGSize(width: (px.width * k).rounded(), height: (px.height * k).rounded())
        let f = UIGraphicsImageRendererFormat()
        f.scale = 1
        f.opaque = true
        let small = UIGraphicsImageRenderer(size: size, format: f).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        let url = temp("jpg")
        guard let data = small.jpegData(compressionQuality: 0.85), (try? data.write(to: url)) != nil else { return nil }
        return Picture(url: url, image: small)
    }

    private static func temp(_ ext: String) -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("crumb-\(UUID().uuidString).\(ext)")
    }

    // MARK: conversation

    func loadThread(_ id: String) async {
        do {
            let t = try await need().thread(id)
            guard route == .request(id) else { return }
            thread = t
            problem = nil
            // The list shows its old rows while it reloads. This one is read now.
            if let i = requests?.firstIndex(where: { $0.shortId == id }) { requests?[i].unread = false }
        } catch { if route == .request(id) { problem = words.error(error) } }
    }

    func sendReply(_ id: String) async {
        let text = reply.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !replyPictures.isEmpty else { return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            let c = try need()
            try await c.reply(id, body: text, files: replyPictures.map { FileInput(url: $0.url) })
            replyPictures.forEach { try? FileManager.default.removeItem(at: $0.url) }
            reply = ""
            replyPictures = []
            // The reply is in. A failed reload must not look like a failed reply.
            if let t = try? await c.thread(id), route == .request(id) { thread = t }
        } catch { problem = words.error(error) }
    }
}

// MARK: - views

struct Screens: View {
    @ObservedObject var model: ScreensModel
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let look = CrumbUI.look(dark: scheme == .dark)
        VStack(spacing: 0) {
            Header(model: model, look: look)
            switch model.route {
            case .home: HomeScreen(model: model, look: look)
            case .form: FormScreen(model: model, look: look)
            case .request(let id): ConversationScreen(model: model, look: look, id: id)
            }
        }
        .background(Color(rgb: look.ground).ignoresSafeArea())
        .foregroundColor(Color(rgb: look.ink))
        .tint(Color(rgb: look.fill))
        .environment(\.locale, Locale(identifier: model.words.tag))
    }
}

private struct Header: View {
    @ObservedObject var model: ScreensModel
    let look: Look

    private var title: String {
        switch model.route {
        case .home: return model.words["yourFeedback"]
        case .form: return model.words["shareFeedback"]
        case .request(let id): return model.thread?.title ?? model.requests?.first { $0.shortId == id }?.title ?? ""
        }
    }

    var body: some View {
        HStack(spacing: 4) {
            Tool(icon: model.atFirst ? "xmark" : "chevron.backward", name: model.words[model.atFirst ? "close" : "back"]) { model.back() }
            Text(title).font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
        }
        .padding(.leading, 4).padding(.trailing, 16)
        .frame(minHeight: 56)
    }
}

private struct HomeScreen: View {
    @ObservedObject var model: ScreensModel
    let look: Look

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 10) {
                if let n = model.notice {
                    Text(n).font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, alignment: .leading).padding(16)
                        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color(rgb: look.line)))
                        .onAppear { UIAccessibility.post(notification: .announcement, argument: n) }
                }
                ForEach(model.waiting) { w in Row(title: w.title, line: model.words["waiting"], unread: false, look: look) }
                if let mine = model.requests {
                    if mine.isEmpty && model.waiting.isEmpty {
                        Text(model.words["noRequests"]).foregroundColor(Color(rgb: look.muted)).padding(.top, 72)
                    }
                    ForEach(mine, id: \.shortId) { r in
                        Button { model.go(.request(r.shortId)) } label: {
                            Row(title: r.title, line: r.unread ? model.words["newReply"] : "\(model.words["status_\(r.status)"]) · \(ago(r.updatedAt, model.words.tag))",
                                unread: r.unread, look: look)
                        }.buttonStyle(.plain)
                    }
                } else if let p = model.problem {
                    Failure(text: p, again: model.words["tryAgain"], look: look) { model.problem = nil; Task { await model.loadHome() } }
                } else {
                    ProgressView().padding(.top, 48)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
        }
        .refreshable { await model.loadHome() }
        Main(label: model.words["shareFeedback"], look: look, wide: true) { model.go(.form) }
            .padding(.horizontal, 16).padding(.vertical, 12)
    }
}

private struct Row: View {
    let title: String
    let line: String
    let unread: Bool
    let look: Look

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.body.weight(.semibold)).lineLimit(2).multilineTextAlignment(.leading)
                Text(line).font(.subheadline.weight(unread ? .semibold : .regular)).foregroundColor(Color(rgb: unread ? look.ink : look.muted))
            }
            Spacer(minLength: 0)
            if unread { Circle().fill(Color(rgb: look.fill)).frame(width: 10, height: 10) }
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .frame(maxWidth: .infinity, minHeight: 64)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(rgb: look.card)))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

private struct FormScreen: View {
    @ObservedObject var model: ScreensModel
    let look: Look
    @State private var menu: Menu?
    @State private var picking = false
    @FocusState private var typing: Bool

    enum Menu { case type, photo }

    private var open: Bool { model.mic == .off && !model.busy }

    var body: some View {
        ZStack(alignment: .topLeading) {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        Button { typing = false; menu = .type } label: {
                            HStack(spacing: 6) {
                                Text(model.words["type_\(model.type.rawValue)"]).font(.subheadline.weight(.semibold))
                                Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundColor(Color(rgb: look.muted))
                            }
                            .padding(.horizontal, 14).frame(minHeight: 44)
                            .background(RoundedRectangle(cornerRadius: 12).fill(Color(rgb: look.card)))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(model.words["type"]): \(model.words["type_\(model.type.rawValue)"])")
                        .accessibilityIdentifier("crumb.type")
                        TextField("", text: $model.title, prompt: Text(model.words["title"]).foregroundColor(Color(rgb: look.muted)))
                            .font(.title3).padding(.top, 18).padding(.bottom, 12).focused($typing)
                            .accessibilityLabel(model.words["title"]).accessibilityIdentifier("crumb.title")
                        Rectangle().fill(Color(rgb: look.line)).frame(height: 1)
                        Editor(text: $model.details, hint: model.words["details"], look: look, minHeight: 130)
                            .focused($typing).padding(.top, 8).accessibilityIdentifier("crumb.details")
                        Attachments(model: model, look: look, pictures: model.pictures, voice: true, open: open)
                        if let n = model.note {
                            Text(n).font(.subheadline).foregroundColor(Color(rgb: look.alert)).padding(.top, 8)
                                .onAppear { UIAccessibility.post(notification: .announcement, argument: n) }
                        }
                    }
                    .padding(.horizontal, 16).padding(.vertical, 8)
                    .disabled(!open)
                }
                bar
            }
            if let m = menu {
                Color.black.opacity(0.001).onTapGesture { menu = nil }.accessibilityHidden(true)
                choices(m)
            }
        }
        .sheet(isPresented: $picking) { PhotoPicker(limit: Crumb.maxFiles - model.pictures.count) { $0.forEach { model.add($0) } } }
    }

    @ViewBuilder private var bar: some View {
        HStack(spacing: 8) {
            switch model.mic {
            case .recording:
                Circle().fill(Color(rgb: look.alert)).frame(width: 12, height: 12).padding(.leading, 8)
                TimelineView(.periodic(from: model.recordStart, by: 1)) { t in
                    Text(clock(t.date.timeIntervalSince(model.recordStart))).font(.body.weight(.semibold).monospacedDigit())
                }
                Spacer()
                Main(label: model.words["stop"], look: look) { model.stopRecording() }
            case .working:
                ProgressView().padding(.leading, 8)
                Text(model.words["voiceWorking"]).font(.subheadline)
                Spacer(minLength: 0)
                Button(model.words["cancel"]) { model.cancelVoice() }.font(.body.weight(.semibold)).foregroundColor(Color(rgb: look.ink)).frame(minHeight: 48).padding(.horizontal, 8)
            case .off:
                Tool(icon: "photo", name: model.words["addPhoto"]) {
                    typing = false
                    if model.shot != nil { menu = .photo } else { picking = true }
                }.disabled(!open || model.pictures.count >= Crumb.maxFiles)
                if model.canRecord {
                    Tool(icon: "mic", name: model.words["voiceNote"]) { typing = false; Task { await model.record() } }.disabled(!open)
                }
                Spacer()
                Main(label: model.words[model.busy ? "sending" : "send"], look: look) { typing = false; Task { await model.send() } }
                    .disabled(!open).opacity(open ? 1 : 0.6)
            }
        }
        .padding(.leading, 8).padding(.trailing, 12).padding(.vertical, 8)
    }

    // A small menu of our own.
    @ViewBuilder private func choices(_ m: Menu) -> some View {
        let box = VStack(spacing: 0) {
            if m == .type {
                ForEach([FeedbackType.bug, .idea, .question], id: \.self) { t in
                    choice(model.words["type_\(t.rawValue)"], on: t == model.type) { model.type = t }
                }
            } else {
                choice(model.words["thisScreen"], picture: model.shot) { model.addShot() }
                choice(model.words["photoLibrary"]) { picking = true }
            }
        }
        .padding(6).frame(width: 230)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(rgb: look.ground)).shadow(color: .black.opacity(0.18), radius: 14, y: 4))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color(rgb: look.line)))
        if m == .type { box.padding(.leading, 16).padding(.top, 58) } else {
            VStack { Spacer(); HStack { box; Spacer() } }.padding(.leading, 16).padding(.bottom, 68)
        }
    }

    private func choice(_ label: String, picture: UIImage? = nil, on: Bool = false, _ pick: @escaping () -> Void) -> some View {
        Button { menu = nil; pick() } label: {
            HStack(spacing: 12) {
                if let picture { Image(uiImage: picture).resizable().scaledToFill().frame(width: 24, height: 40).clipShape(RoundedRectangle(cornerRadius: 5))
                    .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Color(rgb: look.line))) }
                Text(label).fontWeight(on ? .semibold : .regular)
                Spacer()
                if on { Image(systemName: "checkmark").font(.subheadline.weight(.semibold)) }
            }
            .padding(.horizontal, 12).frame(minHeight: 50)
            .background(RoundedRectangle(cornerRadius: 10).fill(Color(rgb: on ? look.card : look.ground)))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct Attachments: View {
    @ObservedObject var model: ScreensModel
    let look: Look
    let pictures: [Picture]
    var voice = false
    let open: Bool

    var body: some View {
        if !pictures.isEmpty || (voice && model.voice != nil) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 14) {
                    if voice, model.voice != nil {
                        HStack(spacing: 6) {
                            Image(systemName: "mic")
                            Text(model.mic == .recording ? model.words["voiceNote"] : clock(model.voiceLength)).font(.subheadline.weight(.semibold))
                        }
                        .padding(.horizontal, 16).frame(height: 72)
                        .background(RoundedRectangle(cornerRadius: 12).fill(Color(rgb: look.card)))
                        .overlay(alignment: .topTrailing) { if open { cross(model.words["voiceNote"]) { model.removeVoice() } } }
                    }
                    ForEach(Array(pictures.enumerated()), id: \.element.id) { i, p in
                        Image(uiImage: p.image).resizable().scaledToFill().frame(width: 72, height: 72).clipShape(RoundedRectangle(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color(rgb: look.line)))
                            .accessibilityLabel("\(model.words["photoLibrary"]) \(i + 1)")
                            .overlay(alignment: .topTrailing) { if open { cross("\(model.words["photoLibrary"]) \(i + 1)") { model.remove(p) } } }
                    }
                }
                .padding(.top, 14).padding(.trailing, 14)
            }
        }
    }

    // A 44 pt target around a small cross on the corner.
    private func cross(_ name: String, _ remove: @escaping () -> Void) -> some View {
        Button(action: remove) {
            Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundColor(Color(rgb: look.ground))
                .frame(width: 24, height: 24).background(Circle().fill(Color(rgb: look.ink)))
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).offset(x: 18, y: -18)
        .accessibilityLabel("\(model.words["remove"]): \(name)")
    }
}

private struct ConversationScreen: View {
    @ObservedObject var model: ScreensModel
    let look: Look
    let id: String
    @State private var picking = false
    @FocusState private var typing: Bool

    var body: some View {
        if let t = model.thread {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(model.words["status_\(t.status)"]).font(.subheadline.weight(.semibold))
                                .padding(.horizontal, 12).padding(.vertical, 5).background(Capsule().fill(Color(rgb: look.card)))
                            if let r = t.statusReason { Text(r).font(.subheadline).foregroundColor(Color(rgb: look.muted)) }
                        }
                        if t.messages.isEmpty { Text(model.words["noMessages"]).foregroundColor(Color(rgb: look.muted)) }
                        ForEach(t.messages) { Bubble(m: $0, words: model.words, look: look).id($0.id) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16).padding(.vertical, 8)
                }
                .onAppear { if let last = t.messages.last { proxy.scrollTo(last.id, anchor: .bottom) } }
                .onChange(of: t.messages.last?.id) { last in if let last { withAnimation { proxy.scrollTo(last, anchor: .bottom) } } }
            }
            Attachments(model: model, look: look, pictures: model.replyPictures, open: !model.busy).padding(.horizontal, 16)
            if let p = model.problem {
                Text(p).font(.subheadline).foregroundColor(Color(rgb: look.alert)).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16)
                    .onAppear { UIAccessibility.post(notification: .announcement, argument: p) }
            }
            HStack(alignment: .bottom, spacing: 6) {
                Tool(icon: "photo", name: model.words["addPhoto"]) { picking = true }.disabled(model.busy || model.replyPictures.count >= Crumb.maxFiles)
                Editor(text: $model.reply, hint: model.words["replyHint"], look: look, minHeight: 24, maxHeight: 110)
                    .focused($typing).disabled(model.busy)
                    .padding(.horizontal, 12).padding(.vertical, 4)
                    .background(RoundedRectangle(cornerRadius: 22).fill(Color(rgb: look.card)))
                    .accessibilityIdentifier("crumb.reply")
                Button { Task { await model.sendReply(id) } } label: {
                    ZStack {
                        Circle().fill(Color(rgb: look.fill))
                        if model.busy { ProgressView().tint(Color(rgb: look.onFill)) } else {
                            Image(systemName: "arrow.up").font(.body.weight(.bold)).foregroundColor(Color(rgb: look.onFill))
                        }
                    }.frame(width: 46, height: 46)
                }
                .buttonStyle(.plain).disabled(model.busy).accessibilityLabel(model.words["send"])
            }
            .padding(.leading, 8).padding(.trailing, 12).padding(.vertical, 8)
            .sheet(isPresented: $picking) { PhotoPicker(limit: Crumb.maxFiles - model.replyPictures.count) { $0.forEach { model.add($0, toReply: true) } } }
        } else {
            Spacer()
            if let p = model.problem {
                Failure(text: p, again: model.words["tryAgain"], look: look) { model.problem = nil; Task { await model.loadThread(id) } }
            } else { ProgressView() }
            Spacer()
        }
    }
}

private struct Bubble: View {
    let m: ThreadMessage
    let words: Words
    let look: Look

    var body: some View {
        VStack(alignment: m.fromTeam ? .leading : .trailing, spacing: 5) {
            Text(m.fromTeam ? "\(m.author) · \(ago(m.createdAt, words.tag))" : ago(m.createdAt, words.tag))
                .font(.footnote).foregroundColor(Color(rgb: look.muted)).padding(.horizontal, 4)
            if !m.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text(m.body).textSelection(.enabled).foregroundColor(Color(rgb: m.fromTeam ? look.ink : look.onFill))
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(RoundedRectangle(cornerRadius: 18).fill(Color(rgb: m.fromTeam ? look.card : look.fill)))
            }
            ForEach(m.files) { f in
                if let url = URL(string: f.url) {
                    Link(destination: url) {
                        if f.mime.hasPrefix("image/") {
                            AsyncImage(url: url) { $0.resizable().scaledToFill() } placeholder: { Color(rgb: look.card) }
                                .frame(width: 180, height: 180).clipShape(RoundedRectangle(cornerRadius: 14))
                        } else {
                            let audio = f.mime.hasPrefix("audio/")
                            Label(audio ? words["voiceNote"] : f.name, systemImage: audio ? "mic" : "doc")
                                .font(.subheadline.weight(.semibold)).lineLimit(1).foregroundColor(Color(rgb: look.ink))
                                .padding(.horizontal, 14).frame(minHeight: 44)
                                .background(RoundedRectangle(cornerRadius: 14).fill(Color(rgb: look.card)))
                        }
                    }.accessibilityLabel(f.name)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: m.fromTeam ? .leading : .trailing)
        .padding(m.fromTeam ? .trailing : .leading, 40)
    }
}

// MARK: - parts

private struct Tool: View {
    let icon: String
    let name: String
    let tap: () -> Void
    @Environment(\.isEnabled) private var on

    var body: some View {
        Button(action: tap) { Image(systemName: icon).font(.system(size: 19, weight: .medium)).frame(width: 46, height: 46).contentShape(Rectangle()) }
            .buttonStyle(.plain).opacity(on ? 1 : 0.4).accessibilityLabel(name)
    }
}

private struct Main: View {
    let label: String
    let look: Look
    var wide = false
    let tap: () -> Void

    var body: some View {
        Button(action: tap) {
            Text(label).font(.body.weight(.semibold)).foregroundColor(Color(rgb: look.onFill))
                .padding(.horizontal, 22).frame(maxWidth: wide ? .infinity : nil, minHeight: wide ? 52 : 46)
                .background(RoundedRectangle(cornerRadius: 14).fill(Color(rgb: look.fill)))
        }.buttonStyle(.plain)
    }
}

private struct Failure: View {
    let text: String
    let again: String
    let look: Look
    let tap: () -> Void

    var body: some View {
        VStack(spacing: 8) {
            Text(text).multilineTextAlignment(.center).foregroundColor(Color(rgb: look.muted))
            Button(again, action: tap).font(.body.weight(.semibold)).foregroundColor(Color(rgb: look.ink)).frame(minHeight: 44)
        }.padding(.horizontal, 24).padding(.top, 48)
    }
}

/// Text that grows with its lines. iOS 15's TextField has one line only.
private struct Editor: View {
    @Binding var text: String
    let hint: String
    let look: Look
    let minHeight: CGFloat
    var maxHeight: CGFloat? = nil

    var body: some View {
        ZStack(alignment: .topLeading) {
            // Sizes the box: a text editor alone takes all the room it gets.
            Text(text.isEmpty ? hint : text + " ").foregroundColor(Color(rgb: look.muted)).opacity(text.isEmpty ? 1 : 0)
                .padding(.vertical, 8).padding(.horizontal, 5).frame(maxWidth: .infinity, alignment: .leading).accessibilityHidden(true)
            TextEditor(text: $text).clearBackground().padding(.horizontal, 0).accessibilityLabel(hint)
        }
        .frame(minHeight: minHeight, maxHeight: maxHeight)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, -5)
    }
}

private extension View {
    // Before iOS 16 the editor's white ground can only be cleared through UIKit.
    @ViewBuilder func clearBackground() -> some View {
        if #available(iOS 16.0, *) { scrollContentBackground(.hidden).background(Color.clear) } else {
            onAppear { UITextView.appearance(whenContainedInInstancesOf: [CrumbHost.self]).backgroundColor = .clear }
        }
    }
}

/// The system's own picker: the app needs no permission to read photos.
private struct PhotoPicker: UIViewControllerRepresentable {
    let limit: Int
    let done: ([UIImage]) -> Void

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var c = PHPickerConfiguration()
        c.filter = .images
        c.selectionLimit = max(1, limit)
        let p = PHPickerViewController(configuration: c)
        p.delegate = context.coordinator
        return p
    }
    func updateUIViewController(_ p: PHPickerViewController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let done: ([UIImage]) -> Void
        init(done: @escaping ([UIImage]) -> Void) { self.done = done }

        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            picker.dismiss(animated: true)
            let done = done
            Task { @MainActor in
                var images: [UIImage] = []
                for r in results where r.itemProvider.canLoadObject(ofClass: UIImage.self) {
                    let image: UIImage? = await withCheckedContinuation { c in
                        r.itemProvider.loadObject(ofClass: UIImage.self) { o, _ in c.resume(returning: o as? UIImage) }
                    }
                    if let image { images.append(image) }
                }
                done(images)
            }
        }
    }
}

private func clock(_ t: TimeInterval) -> String {
    let s = max(0, Int(t))
    return String(format: "%d:%02d", s / 60, s % 60)
}

private func ago(_ iso: String, _ tag: String) -> String {
    guard let d = Crumb.date(iso) else { return "" }
    let f = RelativeDateTimeFormatter()
    f.locale = Locale(identifier: tag)
    f.dateTimeStyle = .named
    return f.localizedString(for: min(d, Date()), relativeTo: Date())
}
#endif
