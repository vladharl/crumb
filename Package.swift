// swift-tools-version:5.9
// The Crumb iOS SDK by link: Xcode looks for this file at the root of the
// repository. The sources and the tests are in sdks/ios.
import PackageDescription

let package = Package(
    name: "crumb",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [.library(name: "Crumb", targets: ["Crumb"])],
    targets: [.target(name: "Crumb", path: "sdks/ios/Sources/Crumb")]
)
