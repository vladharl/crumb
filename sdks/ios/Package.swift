// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "Crumb",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "Crumb", targets: ["Crumb"]),
    ],
    targets: [
        .target(name: "Crumb"),
        .testTarget(name: "CrumbTests", dependencies: ["Crumb"]),
    ]
)
