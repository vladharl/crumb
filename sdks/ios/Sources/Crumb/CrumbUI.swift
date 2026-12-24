#if canImport(UIKit) && canImport(SwiftUI) && os(iOS)
import SwiftUI
import UIKit

/// The ready-made screens: a list of the customer's requests, a form and a
/// conversation, in your workspace's color.
///
///     CrumbUI.open()                   // their requests
///     CrumbUI.openForm()               // straight to the form
///     CrumbUI.openRequest("FB-12")
///
/// In SwiftUI, put `CrumbButton()` anywhere.
@MainActor
public enum CrumbUI {
    /// Your color, such as "#5B2EE5". nil: the color picked in Crumb.
    public static var accent: String?
    /// Offer a picture of the screen under the form. It is sent only when the customer adds it.
    public static var offerScreenshot = true
    /// A language tag, such as "fr". nil: the app's language.
    public static var language: String?

    public static func open() { present(.home) }
    public static func openForm() { present(.form) }
    public static func openRequest(_ shortId: String) { present(.request(shortId)) }

    private static func present(_ first: Route) {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive }) ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
              let window = scene.windows.first(where: \.isKeyWindow) ?? scene.windows.first,
              var top = window.rootViewController else { return }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        guard !(top is CrumbHost) else { return }
        let model = ScreensModel(first: first, shot: offerScreenshot ? picture(of: window) : nil)
        let host = CrumbHost(rootView: Screens(model: model))
        model.close = { [weak host] in host?.dismiss(animated: true) }
        host.modalPresentationStyle = .pageSheet
        top.present(host, animated: true)
    }

    private static func picture(of window: UIWindow) -> UIImage? {
        guard window.bounds.width > 0 else { return nil }
        let f = UIGraphicsImageRendererFormat()
        f.scale = min(window.screen.scale, 2)
        return UIGraphicsImageRenderer(bounds: window.bounds, format: f).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
    }

    static var words: Words {
        Words(language ?? Bundle.main.preferredLocalizations.first ?? Locale.preferredLanguages.first ?? "en")
    }

    // The workspace's color and voice setting from last time, so the screens
    // don't change color as they open.
    static func remember(_ p: Profile) {
        UserDefaults.standard.set(p.accent ?? "", forKey: "crumb.accent")
        UserDefaults.standard.set(p.voice, forKey: "crumb.voice")
    }
    static func look(dark: Bool) -> Look { Look.of(accent: accent ?? UserDefaults.standard.string(forKey: "crumb.accent"), dark: dark) }
    static var voice: Bool { UserDefaults.standard.bool(forKey: "crumb.voice") }
}

final class CrumbHost: UIHostingController<Screens> {
    // Backing out by a swipe must not lose what the customer wrote.
    override func viewDidLoad() {
        super.viewDidLoad()
        rootView.model.onDirty = { [weak self] in self?.isModalInPresentation = $0 }
    }
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || presentingViewController == nil { rootView.model.closed() }
    }
}

/// A "Feedback" button that opens the screens, with a dot when your team has answered.
public struct CrumbButton: View {
    @Environment(\.colorScheme) private var scheme
    @State private var unread = false
    @State private var asked = Date.distantPast
    @State private var queued = false
    @State private var redraw = 0

    public init() {}

    public var body: some View {
        let look = CrumbUI.look(dark: scheme == .dark)
        let words = CrumbUI.words
        Button { CrumbUI.open() } label: {
            HStack(spacing: 8) {
                Text(words["feedback"]).font(.body.weight(.semibold))
                if unread { Circle().fill(Color(rgb: look.onFill)).frame(width: 9, height: 9) }
            }
            .foregroundColor(Color(rgb: look.onFill))
            .padding(.horizontal, 20)
            .frame(minHeight: 48)
            .background(Capsule().fill(Color(rgb: look.fill)))
        }
        .id(redraw)
        .accessibilityLabel(unread ? "\(words["feedback"]), \(words["newReply"])" : words["feedback"])
        .task { await refresh() }
        .onReceive(NotificationCenter.default.publisher(for: Crumb.changedNote).receive(on: RunLoop.main)) { _ in Task { await refresh() } }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in Task { await refresh() } }
    }

    private func refresh() async {
        // Every save of the queue lands here, so ask the server at most every 5 s.
        guard let crumb = Crumb.current, !queued else { return }
        let wait = 5 - Date().timeIntervalSince(asked)
        if wait > 0 {
            queued = true
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            queued = false
        }
        asked = Date()
        guard let n = try? await crumb.unreadCount() else { asked = .distantPast; return }
        unread = n > 0
        // The first run learns the workspace's color here.
        if UserDefaults.standard.object(forKey: "crumb.accent") == nil, let p = try? await crumb.profile() {
            CrumbUI.remember(p)
            redraw += 1
        }
    }
}

extension Color {
    init(rgb: Int) {
        self.init(.sRGB, red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}
#endif
