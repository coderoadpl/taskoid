// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "TaskoidKit",
    platforms: [.macOS(.v26), .iOS(.v26)],
    products: [
        .library(name: "TaskoidAPI", targets: ["TaskoidAPI"]),
        .library(name: "TaskoidStore", targets: ["TaskoidStore"]),
        .library(name: "TaskoidSync", targets: ["TaskoidSync"]),
        .library(name: "TaskoidFeatures", targets: ["TaskoidFeatures"]),
        .library(name: "TaskoidSystem", targets: ["TaskoidSystem"]),
    ],
    targets: [
        .target(name: "TaskoidAPI"),
        .target(name: "TaskoidStore"),
        .target(name: "TaskoidSync", dependencies: ["TaskoidAPI", "TaskoidStore"]),
        .target(name: "TaskoidFeatures", dependencies: ["TaskoidSync", "TaskoidStore"]),
        .target(name: "TaskoidSystem", dependencies: ["TaskoidStore", "TaskoidSync"]),
        .testTarget(name: "TaskoidAPITests", dependencies: ["TaskoidAPI"]),
        .testTarget(name: "TaskoidStoreTests", dependencies: ["TaskoidStore"]),
        .testTarget(name: "TaskoidSyncTests", dependencies: ["TaskoidSync"]),
        .testTarget(name: "TaskoidFeaturesTests", dependencies: ["TaskoidFeatures"]),
        .testTarget(name: "TaskoidSystemTests", dependencies: ["TaskoidSystem"]),
    ],
    swiftLanguageModes: [.v6]
)
