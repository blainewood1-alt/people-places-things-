# SceneCoach (iPhone app)

Point your iPhone at a scene and SceneCoach tells you whether it's a good photo
right now: **Great shot / Good — take it / Almost there / Not yet**, with a score out of
100, plus specific advice like *"Subject is backlit — turn them toward the light"*
or *"Turn slightly right so the subject lands on the grid intersection."*

Everything runs on the phone with Apple's Vision framework. Nothing is uploaded and
there's no account or API key.

## What it checks

| Area | What it looks for | Example advice |
|---|---|---|
| Exposure | Overall brightness, blown highlights, black shadows, washed-out sky | "Tap the brightest part and drag the sun icon down" |
| Light | Flat light, harsh high-contrast light, backlit or shadowed faces | "Turn them toward the light, or use fill flash" |
| Focus | Sharpness of the subject only (a blurred background is fine) | "Tap your subject to focus and hold steady" |
| Stability | Hand shake from the gyroscope | "Tuck your elbows in" |
| Level | Live spirit level from the gyroscope; horizon detection for photos | "Rotate the phone clockwise until the line turns green" |
| Composition | Rule of thirds, headroom, faces cut off, subject too small, busy background | Yellow arrow on screen shows where to move the subject |
| Color | Orange, blue or green color casts (golden light counts as a plus for landscapes and portraits) | "Turn off warm bulbs and use window light" |

It also guesses the scene type (portrait, group, landscape, architecture, food,
general) and adjusts its advice. Centered food and architecture aren't penalized,
for example, and landscapes get horizon tips.

## Screens

- **Viewfinder**: live camera with a rule-of-thirds grid, a level line, boxes on
  faces and the subject, a verdict pill at the top and the two most important fixes
  at the bottom. The analysis updates about twice a second.
- **Center button**: freezes the current analysis and shows the full breakdown
  (every issue, what's working, tips for this kind of scene, and the raw numbers).
- **Photo button**: analyze an existing photo from your library. This also works
  in the Simulator, which has no camera.

## Running it on your iPhone

You need a Mac with **Xcode 15 or newer** and an iPhone on **iOS 17 or newer**.

1. Clone this repo on your Mac and double-click `ios/SceneCoach.swiftpm` (or
   choose File › Open in Xcode and pick that folder). It opens as an app project.
   You don't need to create a project.
2. In Xcode, select the **SceneCoach** target, open **Signing & Capabilities**, and
   choose your Apple ID under **Team**. A free Apple ID works for installing on your
   own phone. If the bundle ID `com.blainewood.scenecoach` is taken, change it in
   `Package.swift`.
3. Plug in your iPhone (or use the same Wi-Fi), pick it as the run destination, and
   press **Run** (⌘R).
4. The first time, iPhone may say the developer isn't trusted. Go to Settings ›
   General › VPN & Device Management, trust your Apple ID, then open the app again.
   You may also need to turn on Settings › Privacy & Security › Developer Mode.

You can also open `SceneCoach.swiftpm` in **Swift Playgrounds** on an iPad or Mac
and run it there.

If Xcode won't open the package, you can make a new iOS App project in Xcode
(SwiftUI, iOS 17), drag the files from `App/` into it, delete the generated
`ContentView.swift` and `…App.swift`, and add an `NSCameraUsageDescription` entry to
Info.plist.

## Code map

```
SceneCoach.swiftpm/
  Package.swift            app name, bundle ID, icon, camera permission text
  App/
    ContentView.swift      app entry point and main camera screen
    CameraService.swift    camera feed, frame sampling, gyroscope (level + shake)
    SceneAnalyzer.swift    the rules: Vision requests → issues, score, advice
    ImageStats.swift       brightness, contrast, clipping, color cast, sharpness
    SceneReport.swift      data model: score, verdict, issues
    AnalysisOverlay.swift  grid, subject boxes, "move here" arrow, level line
    ReportViews.swift      verdict badge, suggestion cards, full report sheet
```

## Tuning

All the cut-offs, like how dark counts as "too dark" or how blurry counts as
"blurry", are in the `Thresholds` enum at the top of `SceneAnalyzer.swift`. They're
reasonable starting values but haven't been tested on real scenes yet. Point
the phone at things you know are good or bad, open the details sheet to see the
**Measurements**, and adjust. Each issue's `penalty:` sets how much it lowers the
score.

## Ideas for later

- **AI critique**: send a frozen frame to a vision model such as Claude for a
  written critique of mood, story and style, which simple rules can't judge.
- **Shutter button**: take the photo in-app once the verdict turns green, or
  auto-capture.
- **Tap to focus/expose** directly in the viewfinder.
- **Your own style**: train a Core ML model on your portfolio picks versus rejects
  so "good" means *your* taste.
