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
    dependencies: [
        .package(url: "https://github.com/apple/swift-openapi-generator", exact: "1.12.2"),
        .package(url: "https://github.com/apple/swift-openapi-runtime", exact: "1.13.4"),
        .package(url: "https://github.com/apple/swift-openapi-urlsession", exact: "1.4.0"),
        .package(url: "https://github.com/apple/swift-http-types", exact: "1.8.0"),
        .package(url: "https://github.com/groue/GRDB.swift", exact: "7.12.1"),
    ],
    targets: [
        .target(
            name: "TaskoidAPI",
            dependencies: [
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "OpenAPIURLSession", package: "swift-openapi-urlsession"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ],
            plugins: [.plugin(name: "OpenAPIGenerator", package: "swift-openapi-generator")]
        ),
        .target(name: "TaskoidStore", dependencies: [.product(name: "GRDB", package: "GRDB.swift")]),
        .executableTarget(name: "TaskoidStoreProbe", dependencies: ["TaskoidStore"]),
        .target(name: "TaskoidSync", dependencies: ["TaskoidAPI", "TaskoidStore"]),
        .target(name: "TaskoidFeatures", dependencies: ["TaskoidSync", "TaskoidStore", "TaskoidSystem"]),
        .target(name: "TaskoidSystem", dependencies: ["TaskoidStore", "TaskoidSync"]),
        .testTarget(name: "TaskoidAPITests", dependencies: ["TaskoidAPI"], resources: [.copy("Fixtures")]),
        .testTarget(name: "TaskoidStoreTests", dependencies: ["TaskoidStore", "TaskoidStoreProbe"]),
        .testTarget(name: "TaskoidSyncTests", dependencies: ["TaskoidSync", "TaskoidAPI", "TaskoidStore", "TaskoidSystem"], resources: [.copy("Fixtures")]),
        .testTarget(name: "TaskoidFeaturesTests", dependencies: ["TaskoidFeatures", "TaskoidSync", "TaskoidStore", "TaskoidAPI", "TaskoidSystem"], resources: [.copy("Fixtures")]),
        .testTarget(name: "TaskoidSystemTests", dependencies: ["TaskoidSystem", "TaskoidStore", "TaskoidSync"]),
    ],
    swiftLanguageModes: [.v6]
)
