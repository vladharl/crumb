import Crumb
import SwiftUI

// CRUMB_URL and CRUMB_TOKEN come from the scheme or the test. Without them the
// app talks to sdks/demo/server.mjs on this Mac.
@main
struct DemoApp: App {
    init() {
        let env = ProcessInfo.processInfo.environment
        let crumb = Crumb.start(baseURL: env["CRUMB_URL"] ?? "http://localhost:4700", channel: "beta")
        let token = env["CRUMB_TOKEN"] ?? "demo"
        Task { await crumb.identify(.token { token }) }
    }

    var body: some Scene {
        WindowGroup { Orders() }
    }
}

struct Orders: View {
    private let orders = [("1184", "Corner Table", "$86.20"), ("1183", "Elm Street Office", "$214.00"), ("1182", "R. Okafor", "$31.75")]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Orders").font(.largeTitle.bold()).padding(20)
            ForEach(orders, id: \.0) { o in
                HStack {
                    VStack(alignment: .leading) {
                        Text(o.1).font(.headline)
                        Text("Order \(o.0)").foregroundColor(.secondary)
                    }
                    Spacer()
                    Text(o.2)
                }.padding(20)
                Divider()
            }
            Spacer()
            HStack { Spacer(); CrumbButton() }.padding(20)
        }
    }
}
