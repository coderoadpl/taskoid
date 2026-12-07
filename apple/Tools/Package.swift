// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "TaskoidAppleTools",
    platforms: [.macOS(.v13)],
    dependencies: [
        .package(url: "https://github.com/yonaskolb/XcodeGen.git", exact: "2.49.0"),
    ],
    targets: []
)
