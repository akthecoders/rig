// swift-tools-version: 6.0
import PackageDescription
import Foundation

let usage = URL(fileURLWithPath:#filePath).deletingLastPathComponent().appendingPathComponent("VoiceUsage.plist").path

let package = Package(name: "HarnessMac", platforms: [.macOS(.v14)], targets: [
    .executableTarget(name: "HarnessMac", resources: [.copy("Resources/Review")],
        linkerSettings: [.unsafeFlags(["-Xlinker","-sectcreate","-Xlinker","__TEXT","-Xlinker","__info_plist","-Xlinker",usage])]),
    .testTarget(name: "HarnessMacTests", dependencies: ["HarnessMac"])
])
