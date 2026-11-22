import CoreGraphics
import SwiftUI

/// What kind of photo the analyzer thinks you are taking. Used to tailor advice.
enum SceneType: String {
    case portrait = "Portrait"
    case group = "Group"
    case landscape = "Landscape"
    case architecture = "Architecture"
    case food = "Food"
    case general = "General"

    var symbol: String {
        switch self {
        case .portrait: return "person.crop.square"
        case .group: return "person.3"
        case .landscape: return "mountain.2"
        case .architecture: return "building.columns"
        case .food: return "fork.knife"
        case .general: return "camera.viewfinder"
        }
    }
}

/// One problem with the scene and what to do about it.
struct Issue: Identifiable, Hashable {
    enum Category: String {
        case exposure = "Exposure"
        case light = "Light"
        case focus = "Focus"
        case stability = "Stability"
        case level = "Level"
        case composition = "Composition"
        case color = "Color"

        var symbol: String {
            switch self {
            case .exposure: return "sun.max"
            case .light: return "lightbulb"
            case .focus: return "scope"
            case .stability: return "hand.raised"
            case .level: return "level"
            case .composition: return "squareshape.split.3x3"
            case .color: return "paintpalette"
            }
        }
    }

    let category: Category
    let title: String
    let advice: String
    /// Points taken off the 100-point score.
    let penalty: Int

    var id: String { title }

    init(_ category: Category, _ title: String, _ advice: String, penalty: Int) {
        self.category = category
        self.title = title
        self.advice = advice
        self.penalty = penalty
    }
}

/// Good / bad verdict derived from the score.
enum Verdict {
    case great, good, fair, poor

    init(score: Int) {
        switch score {
        case 85...: self = .great
        case 70..<85: self = .good
        case 50..<70: self = .fair
        default: self = .poor
        }
    }

    var label: String {
        switch self {
        case .great: return "Great shot"
        case .good: return "Good — take it"
        case .fair: return "Almost there"
        case .poor: return "Not yet"
        }
    }

    var symbol: String {
        switch self {
        case .great: return "checkmark.seal.fill"
        case .good: return "checkmark.circle.fill"
        case .fair: return "exclamationmark.triangle.fill"
        case .poor: return "xmark.octagon.fill"
        }
    }

    var color: Color {
        switch self {
        case .great: return .green
        case .good: return .mint
        case .fair: return .yellow
        case .poor: return .red
        }
    }

    var isGood: Bool { self == .great || self == .good }
}

/// Raw numbers behind the verdict, shown in the details sheet.
struct SceneMetrics {
    var brightness: Double = 0      // mean luminance, 0–255
    var contrast: Double = 0        // luminance standard deviation
    var sharpness: Double = 0       // variance of the Laplacian on the subject
    var highlightClip: Double = 0   // fraction of pure-white pixels
    var shadowClip: Double = 0      // fraction of pure-black pixels
    var warmth: Double = 0          // (R − B) / luminance in the mid-tones
}

/// Everything the analyzer found in one frame or photo.
/// All rectangles and points are normalized (0–1) with the origin at the TOP-LEFT.
struct SceneReport {
    var score: Int
    var sceneType: SceneType
    var issues: [Issue]            // most important first
    var strengths: [String]
    var tips: [String]
    var subjectRect: CGRect?
    var faceRects: [CGRect]
    var subjectCenter: CGPoint?
    var suggestedTarget: CGPoint?  // where the subject would sit better
    var metrics: SceneMetrics

    var verdict: Verdict { Verdict(score: score) }

    var headline: String {
        if let top = issues.first { return top.title }
        return "Looks great — take the shot"
    }

    static let empty = SceneReport(
        score: 0, sceneType: .general, issues: [], strengths: [], tips: [],
        subjectRect: nil, faceRects: [], subjectCenter: nil, suggestedTarget: nil,
        metrics: SceneMetrics()
    )
}

extension CGRect {
    var area: CGFloat { width * height }
    var center: CGPoint { CGPoint(x: midX, y: midY) }
}

extension CGPoint {
    func distance(to other: CGPoint) -> CGFloat {
        hypot(x - other.x, y - other.y)
    }
}
