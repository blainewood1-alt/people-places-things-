import CoreImage
import UIKit
import Vision

/// Extra signals available only when looking through the live camera.
struct LiveContext {
    /// Phone roll in degrees (0 = level, positive = rotated clockwise). Nil when the phone is lying flat.
    var rollDegrees: Double?
    /// Smoothed rotation rate in rad/s — a proxy for hand shake.
    var shake: Double = 0
}

/// Tuning knobs. These are starting points; adjust after trying the app on real scenes.
enum Thresholds {
    static let tooDark = 45.0
    static let aBitDark = 75.0
    static let aBitBright = 180.0
    static let tooBright = 205.0
    static let blownHighlights = 0.08
    static let crushedShadows = 0.20
    static let flatContrast = 32.0
    static let blurry = 60.0
    static let soft = 150.0
    static let shaky = 0.5
    static let levelTolerance = 1.5
    static let warmCast = 0.25
    static let coolCast = -0.20
    static let greenTint = 0.10
}

/// Looks at an image and decides whether it is a good photo and how to improve it.
/// Runs fully on-device with Apple's Vision framework — no network, no uploads.
final class SceneAnalyzer {
    private let ciContext = CIContext(options: [.cacheIntermediates: false])

    // MARK: Entry points

    func analyze(uiImage: UIImage) -> SceneReport {
        guard let cgImage = uiImage.cgImage else { return .empty }
        let image = CIImage(cgImage: cgImage).oriented(CGImagePropertyOrientation(uiImage.imageOrientation))
        return analyze(image: image, live: nil)
    }

    /// `image` must already be upright.
    func analyze(image input: CIImage, live: LiveContext?) -> SceneReport {
        let image = input.transformed(by: CGAffineTransform(translationX: -input.extent.minX,
                                                            y: -input.extent.minY))
        guard let bitmap = RGBABitmap.render(image, maxDimension: 480, context: ciContext) else {
            return .empty
        }
        let luma = bitmap.luminance()
        let tone = ImageMeasure.tone(bitmap, luma: luma)
        let vision = runVision(on: image)
        let scene = classifyScene(vision)

        var builder = ReportBuilder()
        builder.metrics.brightness = tone.meanLuma
        builder.metrics.contrast = tone.contrast
        builder.metrics.highlightClip = tone.highlightClip
        builder.metrics.shadowClip = tone.shadowClip
        builder.metrics.warmth = tone.warmth
        builder.faceRects = vision.faces

        checkExposure(tone, scene: scene, into: &builder)
        let subject = checkComposition(vision, scene: scene, into: &builder)
        checkFaceLight(vision, tone: tone, luma: luma, bitmap: bitmap, into: &builder)
        checkFocus(subject, luma: luma, bitmap: bitmap, into: &builder)
        checkStabilityAndLevel(live: live, horizonDegrees: vision.horizonDegrees, into: &builder)
        checkColor(tone, scene: scene, into: &builder)

        return builder.build(scene: scene)
    }

    // MARK: Vision

    private struct VisionFindings {
        var faces: [CGRect] = []        // top-left normalized
        var attention: [CGRect] = []    // where a viewer's eye goes first
        var objects: [CGRect] = []      // distinct object-like regions
        var horizonDegrees: Double?
        var labels: [String] = []           // scene labels with confidence > 0.3
    }

    private func runVision(on image: CIImage) -> VisionFindings {
        // Vision doesn't need full resolution; 1024px keeps live analysis quick.
        let scale = min(1, 1024 / max(image.extent.width, image.extent.height))
        let small = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let handler = VNImageRequestHandler(ciImage: small, orientation: .up, options: [.ciContext: ciContext])

        let faceRequest = VNDetectFaceRectanglesRequest()
        let attentionRequest = VNGenerateAttentionBasedSaliencyImageRequest()
        let objectRequest = VNGenerateObjectnessBasedSaliencyImageRequest()
        let horizonRequest = VNDetectHorizonRequest()
        let classifyRequest = VNClassifyImageRequest()

        // Run separately so one failure (some requests are unavailable in the Simulator)
        // doesn't throw away the others.
        for request in [faceRequest, attentionRequest, objectRequest, horizonRequest, classifyRequest] as [VNRequest] {
            try? handler.perform([request])
        }

        var findings = VisionFindings()
        findings.faces = (faceRequest.results ?? [])
            .map { Self.topLeft($0.boundingBox) }
            .filter { $0.area > 0.001 }
        findings.attention = (attentionRequest.results?.first?.salientObjects ?? [])
            .map { Self.topLeft($0.boundingBox) }
        findings.objects = (objectRequest.results?.first?.salientObjects ?? [])
            .map { Self.topLeft($0.boundingBox) }
        if let angle = horizonRequest.results?.first?.angle {
            findings.horizonDegrees = Double(angle) * 180 / .pi
        }
        findings.labels = (classifyRequest.results ?? [])
            .filter { $0.confidence > 0.3 }
            .map { $0.identifier }
        return findings
    }

    /// Vision uses a bottom-left origin; the UI uses top-left.
    private static func topLeft(_ box: CGRect) -> CGRect {
        CGRect(x: box.minX, y: 1 - box.maxY, width: box.width, height: box.height)
    }

    private func classifyScene(_ v: VisionFindings) -> SceneType {
        let bigFaces = v.faces.filter { $0.area > 0.008 }
        if bigFaces.count >= 2 { return .group }
        if bigFaces.count == 1 { return .portrait }

        func matches(_ keywords: [String]) -> Bool {
            v.labels.contains { label in keywords.contains { label.contains($0) } }
        }
        if matches(["food", "dish", "dessert", "meal", "baked", "fruit", "vegetable",
                    "drink", "coffee", "cake", "pizza", "salad", "sandwich"]) {
            return .food
        }
        if matches(["building", "architecture", "skyscraper", "bridge", "church", "tower",
                    "house", "structure", "cityscape", "interior_room", "monument"]) {
            return .architecture
        }
        if matches(["sky", "mountain", "beach", "ocean", "sea", "lake", "shore", "sunset",
                    "sunrise", "landscape", "field", "forest", "desert", "waterfall",
                    "river", "hill", "snow", "canyon", "grass"]) {
            return .landscape
        }
        return .general
    }

    // MARK: Checks

    private func checkExposure(_ tone: ToneStats, scene: SceneType, into b: inout ReportBuilder) {
        let m = tone.meanLuma
        if m < Thresholds.tooDark {
            b.add(.exposure, "Too dark",
                  "Find more light, or tap your subject and drag the sun icon up. In low light, brace the phone and let Night mode work.",
                  penalty: 25)
        } else if m < Thresholds.aBitDark {
            b.add(.exposure, "A bit dark",
                  "Tap your subject, then drag the sun icon up a notch to brighten.",
                  penalty: 12)
        } else if m > Thresholds.tooBright {
            b.add(.exposure, "Too bright",
                  "Tap the brightest part of the scene and drag the sun icon down, or reposition so the light is behind you.",
                  penalty: 22)
        } else if m > Thresholds.aBitBright {
            b.add(.exposure, "A bit bright",
                  "Drag the sun icon down slightly to hold detail in the bright areas.",
                  penalty: 10)
        } else {
            b.strengths.append("Exposure looks balanced")
        }

        let blown = tone.highlightClip > Thresholds.blownHighlights
        let crushed = tone.shadowClip > Thresholds.crushedShadows
        if blown && crushed {
            b.add(.light, "Harsh, high-contrast light",
                  "The light is harsher than the camera can capture. Turn so light falls from the side, move into open shade, or wait for softer light.",
                  penalty: 12)
        } else if blown && m <= Thresholds.tooBright {
            let pct = Int((tone.highlightClip * 100).rounded())
            b.add(.exposure, "Blown highlights",
                  "About \(pct)% of the frame is pure white. Lower exposure, or reframe to leave out the bright sky or window.",
                  penalty: 12)
        } else if crushed && m >= Thresholds.tooDark {
            b.add(.exposure, "Crushed shadows",
                  "Large areas are pure black. Lift exposure or add light — unless you're going for a silhouette.",
                  penalty: 8)
        }

        if scene == .landscape && tone.topThirdLuma > 240 && !blown {
            b.add(.exposure, "Washed-out sky",
                  "Tap the sky to expose for it, or tilt down to include less sky.",
                  penalty: 8)
        }

        if tone.contrast < Thresholds.flatContrast && m >= Thresholds.tooDark && m <= Thresholds.tooBright {
            b.add(.light, "Flat light",
                  "There's little contrast. Look for light from the side, a darker background, or a bolder color to make the subject pop.",
                  penalty: 8)
        } else if tone.contrast > 45 && !(blown && crushed) {
            b.strengths.append("Good contrast")
        }
    }

    /// Returns the region used as the main subject.
    private func checkComposition(_ v: VisionFindings, scene: SceneType, into b: inout ReportBuilder) -> CGRect? {
        let primaryFace = v.faces.max { $0.area < $1.area }

        var subject: CGRect?
        if v.faces.count >= 2, let first = v.faces.first {
            subject = v.faces.dropFirst().reduce(first) { $0.union($1) }
        } else if let face = primaryFace {
            subject = face
        } else if let salient = v.attention.max(by: { $0.area < $1.area }), salient.area < 0.8 {
            subject = salient
        }
        b.subjectRect = subject

        guard let subject else {
            if scene != .landscape {
                b.add(.composition, "No clear subject",
                      "Decide what the photo is about, then get closer so it's obviously the star.",
                      penalty: 8)
            }
            return nil
        }

        let center = subject.center
        b.subjectCenter = center
        var handledPlacement = false

        // People: faces cut off, headroom, eye line.
        if v.faces.contains(where: { $0.minX < 0.01 || $0.maxX > 0.99 || $0.maxY > 0.99 }) {
            b.add(.composition, "Face cut off at the edge",
                  "Step back or recompose so every face is fully in the frame.",
                  penalty: 12)
        }
        if let face = primaryFace, v.faces.count == 1 {
            let headTop = face.minY - face.height * 0.35   // the box stops around the eyebrows
            let eyeLine = face.minY + face.height * 0.4
            if headTop < 0 && face.height < 0.4 {
                b.add(.composition, "Top of head cut off",
                      "Tilt up slightly or step back — crop at the forehead only on tight headshots.",
                      penalty: 10)
                handledPlacement = true
            } else if eyeLine > 0.5 && face.height < 0.3 {
                b.add(.composition, "Too much headroom",
                      "Their eyes are below the middle of the frame. Tilt down a little so the eyes sit on the upper grid line.",
                      penalty: 10)
                b.suggestedTarget = CGPoint(x: center.x, y: 1.0 / 3.0 + face.height * 0.1)
                handledPlacement = true
            } else if eyeLine > 0.18 && eyeLine < 0.45 {
                b.strengths.append("Eyes near the upper third — classic portrait framing")
                handledPlacement = true   // centered portraits are fine; don't force thirds
            }
            if face.area < 0.006 && scene == .portrait {
                b.add(.composition, "Subject is small",
                      "Step closer or zoom to 2× so their face fills more of the shot.",
                      penalty: 10)
            }
        } else if v.faces.isEmpty && subject.area < 0.02 && scene != .landscape {
            let pct = max(1, Int((subject.area * 100).rounded()))
            b.add(.composition, "Subject is small",
                  "Your subject fills only about \(pct)% of the frame. Get closer.",
                  penalty: 12)
        }

        // Non-people subjects running into the frame edge.
        if v.faces.isEmpty && scene != .landscape && subject.area > 0.03 && subject.area < 0.6 {
            var edges: [String] = []
            if subject.minX < 0.005 && subject.maxX < 0.95 { edges.append("left") }
            if subject.maxX > 0.995 && subject.minX > 0.05 { edges.append("right") }
            if subject.minY < 0.005 && subject.maxY < 0.95 { edges.append("top") }
            if subject.maxY > 0.995 && subject.minY > 0.05 { edges.append("bottom") }
            if let edge = edges.first {
                b.add(.composition, "Subject touches the \(edge) edge",
                      "Step back or shift the frame so your subject has some breathing room.",
                      penalty: 6)
            }
        }

        // Rule of thirds.
        if !handledPlacement && subject.area < 0.35 {
            let thirds = [CGPoint(x: 1.0 / 3, y: 1.0 / 3), CGPoint(x: 2.0 / 3, y: 1.0 / 3),
                          CGPoint(x: 1.0 / 3, y: 2.0 / 3), CGPoint(x: 2.0 / 3, y: 2.0 / 3)]
            let nearest = thirds.min { center.distance(to: $0) < center.distance(to: $1) }!
            let toThird = center.distance(to: nearest)
            let toMiddle = center.distance(to: CGPoint(x: 0.5, y: 0.5))

            if toThird < 0.08 {
                b.strengths.append("Subject sits on a rule-of-thirds point")
            } else if toMiddle < 0.07 {
                if scene == .food || scene == .architecture {
                    b.strengths.append("Centered subject suits the symmetry")
                } else {
                    b.add(.composition, "Dead-center subject",
                          "Centered can feel static. \(Self.direction(from: center, to: nearest)) so the subject lands where the grid lines cross.",
                          penalty: 6)
                    b.suggestedTarget = nearest
                }
            } else if toThird > 0.12 {
                b.add(.composition, "Unbalanced framing",
                      "\(Self.direction(from: center, to: nearest)) to move your subject onto a grid intersection.",
                      penalty: 8)
                b.suggestedTarget = nearest
            }
        } else if subject.area >= 0.35 {
            b.strengths.append("Subject fills the frame")
        }

        // Clutter.
        if v.objects.count >= 4 && scene != .landscape {
            b.add(.composition, "Busy background",
                  "Several things compete for attention. Move closer, change your angle for a simpler background, or use Portrait mode to blur it.",
                  penalty: 8)
        }

        return subject
    }

    /// Turns "subject needs to move this way in the frame" into "move the camera this way".
    private static func direction(from subject: CGPoint, to target: CGPoint) -> String {
        var parts: [String] = []
        let dx = target.x - subject.x
        let dy = target.y - subject.y
        // Turning the camera right moves the scene left in the frame, and vice versa.
        if dx < -0.04 { parts.append("turn slightly right") } else if dx > 0.04 { parts.append("turn slightly left") }
        // Tilting the camera down moves the scene up in the frame.
        if dy < -0.04 { parts.append("tilt down a touch") } else if dy > 0.04 { parts.append("tilt up a touch") }
        guard !parts.isEmpty else { return "Nudge the frame" }
        let sentence = parts.joined(separator: " and ")
        return sentence.prefix(1).uppercased() + sentence.dropFirst()
    }

    private func checkFaceLight(_ v: VisionFindings, tone: ToneStats, luma: [Float],
                                bitmap: RGBABitmap, into b: inout ReportBuilder) {
        guard let face = v.faces.max(by: { $0.area < $1.area }),
              let faceLuma = ImageMeasure.meanLuma(luma, width: bitmap.width, height: bitmap.height, in: face)
        else { return }

        if faceLuma < 70 && tone.meanLuma - faceLuma > 35 {
            b.add(.light, "Subject is backlit",
                  "Their face is in shadow against a bright background. Turn them toward the light, tap their face to expose for it, or use fill flash.",
                  penalty: 15)
        } else if faceLuma < 60 {
            b.add(.light, "Face is in shadow",
                  "Turn them toward the light, or move to where light falls on their face.",
                  penalty: 10)
        } else if faceLuma > 225 {
            b.add(.light, "Face is overexposed",
                  "Tap their face to set exposure, or move them out of direct sun.",
                  penalty: 10)
        } else if faceLuma > 90 && faceLuma < 200 {
            b.strengths.append("Face is well lit")
        }
    }

    private func checkFocus(_ subject: CGRect?, luma: [Float], bitmap: RGBABitmap, into b: inout ReportBuilder) {
        let region = subject ?? CGRect(x: 0, y: 0, width: 1, height: 1)
        let sharp = ImageMeasure.sharpness(luma, width: bitmap.width, height: bitmap.height, in: region)
        b.metrics.sharpness = sharp
        if sharp < Thresholds.blurry {
            b.add(.focus, "Blurry",
                  "Tap your subject to focus, hold the phone with both hands, and add light so the shutter can be faster.",
                  penalty: 20)
        } else if sharp < Thresholds.soft {
            b.add(.focus, "Slightly soft",
                  "Tap your subject to lock focus and hold steady.",
                  penalty: 8)
        } else {
            b.strengths.append(subject == nil ? "Image is sharp" : "Subject is sharp")
        }
    }

    private func checkStabilityAndLevel(live: LiveContext?, horizonDegrees: Double?, into b: inout ReportBuilder) {
        if let live, live.shake > Thresholds.shaky {
            b.add(.stability, "Hold steady",
                  "The phone is moving. Tuck your elbows in, or lean against something solid.",
                  penalty: 10)
        }

        if let roll = live?.rollDegrees {
            let tilt = abs(roll)
            if tilt > Thresholds.levelTolerance && tilt < 30 {
                let way = roll > 0 ? "counter-clockwise" : "clockwise"
                b.add(.level, "Tilted \(Int(tilt.rounded()))°",
                      "Rotate the phone \(way) until the level line turns green.",
                      penalty: min(15, 4 + Int(tilt)))
            } else if tilt <= Thresholds.levelTolerance {
                b.strengths.append("Camera is level")
            }
        } else if let horizon = horizonDegrees {
            let tilt = abs(horizon)
            if tilt > Thresholds.levelTolerance && tilt < 20 {
                b.add(.level, "Crooked horizon",
                      "The horizon tilts about \(Int(tilt.rounded()))°. Level the camera, or straighten it with the Crop tool in Photos.",
                      penalty: 10)
            }
        }
    }

    private func checkColor(_ tone: ToneStats, scene: SceneType, into b: inout ReportBuilder) {
        if tone.warmth > Thresholds.warmCast {
            if scene == .landscape || scene == .portrait {
                b.strengths.append("Warm, golden light")
            } else {
                b.add(.color, "Orange color cast",
                      "Everything looks orange or yellow. If that isn't the mood you want, turn off warm bulbs and use window light, or correct the white balance when editing.",
                      penalty: 5)
            }
        } else if tone.warmth < Thresholds.coolCast {
            b.add(.color, "Blue color cast",
                  "The scene looks cold — common in shade or overcast light. Warm it up when editing, or move into sunlight.",
                  penalty: 5)
        }
        if tone.tint > Thresholds.greenTint {
            b.add(.color, "Green tint",
                  "Fluorescent light or nearby foliage is tinting the scene green. Move to natural light, or fix the tint when editing.",
                  penalty: 5)
        }
    }
}

// MARK: - Report assembly

private struct ReportBuilder {
    var issues: [Issue] = []
    var strengths: [String] = []
    var subjectRect: CGRect?
    var faceRects: [CGRect] = []
    var subjectCenter: CGPoint?
    var suggestedTarget: CGPoint?
    var metrics = SceneMetrics()

    mutating func add(_ category: Issue.Category, _ title: String, _ advice: String, penalty: Int) {
        guard !issues.contains(where: { $0.title == title }) else { return }
        issues.append(Issue(category, title, advice, penalty: penalty))
    }

    func build(scene: SceneType) -> SceneReport {
        let total = issues.reduce(0) { $0 + $1.penalty }
        let showArrow = issues.contains { $0.category == .composition }
        return SceneReport(
            score: max(0, min(100, 100 - total)),
            sceneType: scene,
            issues: issues.sorted { $0.penalty > $1.penalty },
            strengths: strengths,
            tips: Self.tips(for: scene),
            subjectRect: subjectRect,
            faceRects: faceRects,
            subjectCenter: subjectCenter,
            suggestedTarget: showArrow ? suggestedTarget : nil,
            metrics: metrics
        )
    }

    static func tips(for scene: SceneType) -> [String] {
        switch scene {
        case .portrait:
            return ["Focus on the nearest eye.",
                    "Shoot at their eye level, and use Portrait mode or more distance from the background to soften distractions."]
        case .group:
            return ["Get everyone's faces at roughly the same distance from the camera.",
                    "Take a burst — someone will always blink."]
        case .landscape:
            return ["Put the horizon on the top or bottom grid line, not through the middle.",
                    "Include something in the foreground — a rock, path or branch — for depth."]
        case .architecture:
            return ["Keep the phone upright, not tilted back, so buildings don't lean.",
                    "If there's symmetry, stand dead-center and use it."]
        case .food:
            return ["Shoot straight down for flat dishes, or at about 45° for tall ones.",
                    "Soft window light from the side beats overhead lights."]
        case .general:
            return ["Look for lines that lead the eye to your subject.",
                    "Check the edges of the frame for distractions before you shoot."]
        }
    }
}

extension CGImagePropertyOrientation {
    init(_ orientation: UIImage.Orientation) {
        switch orientation {
        case .up: self = .up
        case .upMirrored: self = .upMirrored
        case .down: self = .down
        case .downMirrored: self = .downMirrored
        case .left: self = .left
        case .leftMirrored: self = .leftMirrored
        case .right: self = .right
        case .rightMirrored: self = .rightMirrored
        @unknown default: self = .up
        }
    }
}
