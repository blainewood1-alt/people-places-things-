// swift-tools-version: 5.9

// This is an Xcode "App Playground" package. Open the SceneCoach.swiftpm folder
// in Xcode 15+ (or Swift Playgrounds on iPad) and press Run.

import PackageDescription
import AppleProductTypes

let package = Package(
    name: "SceneCoach",
    platforms: [
        .iOS("17.0")
    ],
    products: [
        .iOSApplication(
            name: "SceneCoach",
            targets: ["AppModule"],
            bundleIdentifier: "com.blainewood.scenecoach",
            displayVersion: "0.1",
            bundleVersion: "1",
            appIcon: .placeholder(icon: .camera),
            accentColor: .presetColor(.yellow),
            supportedDeviceFamilies: [
                .phone
            ],
            supportedInterfaceOrientations: [
                .portrait
            ],
            capabilities: [
                .camera(purposeString: "SceneCoach looks through the camera to judge the scene and suggest how to frame your photo. Nothing is recorded or uploaded.")
            ]
        )
    ],
    targets: [
        .executableTarget(
            name: "AppModule",
            path: "App"
        )
    ]
)
