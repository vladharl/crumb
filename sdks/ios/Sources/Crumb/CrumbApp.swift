import Foundation
#if canImport(UIKit)
import UIKit
#endif
#if canImport(Network)
import Network
#endif

// App wiring: device context, and sends what waits at start, each time the
// app becomes active, and when the network comes back.
//
//     let crumb = Crumb.start(baseURL: "https://crumb.example.com")
//     await crumb.identify(.token { try await api.crumbToken() })  // your backend signs it
//     await crumb.submit(.bug, title: "Order screen freezes")
extension Crumb {
    private static let shared = SharedBox()

    /// The instance start() made, or nil before it.
    public static var current: Crumb? { shared.current }

    /// Makes the app's one Crumb (later calls return the same one) and starts sending.
    public static func start(baseURL: String, workspace: String? = nil, channel: String? = nil) -> Crumb {
        shared.get {
            let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            let crumb = Crumb(baseURL: baseURL, context: deviceContext(channel: channel), workspace: workspace,
                              voiceDir: support.appendingPathComponent("Crumb/voice", isDirectory: true),
                              seenStore: FileStore(url: support.appendingPathComponent("Crumb/seen.json")))
            #if canImport(UIKit) && !os(watchOS)
            NotificationCenter.default.addObserver(
                forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil
            ) { _ in Task { await crumb.flush() } }
            #endif
            #if canImport(Network)
            let monitor = NWPathMonitor()
            let state = OnlineState()
            monitor.pathUpdateHandler = { path in
                // Network back: send now, whatever the wait said.
                if state.update(path.status == .satisfied) { Task { await crumb.flush(force: true) } }
            }
            monitor.start(queue: DispatchQueue(label: "crumb.network"))
            shared.monitor = monitor
            #endif
            Task { await crumb.flush() }
            return crumb
        }
    }

    public static func deviceContext(channel: String? = nil) -> DeviceContext {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
        var platform: String?
        var os: String?
        #if canImport(UIKit) && os(iOS)
        platform = "ios"
        os = "iOS \(UIDevice.current.systemVersion)"
        #endif
        return DeviceContext(platform: platform, os: os, device: modelName(), appVersion: version,
                             channel: channel, locale: Locale.preferredLanguages.first)
    }

    /// The hardware id, e.g. "iPhone17,1" (Crumb shows it as sent).
    static func modelName() -> String? {
        var info = utsname()
        uname(&info)
        let id = withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
        return id.isEmpty ? nil : id
    }
}

final class SharedBox: @unchecked Sendable {
    private let lock = NSLock()
    private var crumb: Crumb?
    var monitor: AnyObject?
    var current: Crumb? { lock.lock(); defer { lock.unlock() }; return crumb }
    func get(_ make: () -> Crumb) -> Crumb {
        lock.lock(); defer { lock.unlock() }
        if let c = crumb { return c }
        let c = make()
        crumb = c
        return c
    }
}

/// Remembers the last network state; update() says whether it just came back.
final class OnlineState: @unchecked Sendable {
    private let lock = NSLock()
    private var online = true
    func update(_ on: Bool) -> Bool {
        lock.lock(); defer { lock.unlock() }
        let back = on && !online
        online = on
        return back
    }
}
