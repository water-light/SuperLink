// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "WebRTC-SPM",
    platforms: [
        .iOS(.v15),
    ],
    products: [
        .library(
            name: "WebRTC",
            targets: ["WebRTC"]
        ),
    ],
    targets: [
        .binaryTarget(
            name: "WebRTC",
            url: "https://github.com/webrtc-sdk/Specs/releases/download/137.7151.12/WebRTC.xcframework.zip",
            checksum: "0ab4c953b39b69652ceafcda8de51c02a00c109d48322e6b726c98a3badf3cef"
        ),
    ]
)
