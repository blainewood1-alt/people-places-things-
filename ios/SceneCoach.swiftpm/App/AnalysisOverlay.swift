import SwiftUI

/// Draws the rule-of-thirds grid, detected subject/faces, and a "move it here" arrow
/// on top of the viewfinder or a photo. Must be laid out at the image's exact frame.
struct AnalysisOverlay: View {
    let report: SceneReport?
    var showGrid = true

    var body: some View {
        Canvas { context, size in
            func point(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x * size.width, y: p.y * size.height) }
            func rect(_ r: CGRect) -> CGRect {
                CGRect(x: r.minX * size.width, y: r.minY * size.height,
                       width: r.width * size.width, height: r.height * size.height)
            }

            if showGrid {
                var grid = Path()
                for f in [1.0 / 3, 2.0 / 3] {
                    grid.move(to: CGPoint(x: size.width * f, y: 0))
                    grid.addLine(to: CGPoint(x: size.width * f, y: size.height))
                    grid.move(to: CGPoint(x: 0, y: size.height * f))
                    grid.addLine(to: CGPoint(x: size.width, y: size.height * f))
                }
                context.stroke(grid, with: .color(.white.opacity(0.35)), lineWidth: 0.75)
            }

            guard let report else { return }

            for face in report.faceRects {
                context.stroke(Path(roundedRect: rect(face), cornerRadius: 6),
                               with: .color(.yellow), lineWidth: 1.5)
            }
            if report.faceRects.isEmpty, let subject = report.subjectRect {
                context.stroke(Path(roundedRect: rect(subject), cornerRadius: 8),
                               with: .color(.white.opacity(0.8)),
                               style: StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
            }

            if let from = report.subjectCenter, let to = report.suggestedTarget {
                let a = point(from), b = point(to)
                var line = Path()
                line.move(to: a)
                line.addLine(to: b)
                context.stroke(line, with: .color(.yellow), style: StrokeStyle(lineWidth: 2.5, lineCap: .round))

                // Arrowhead
                let angle = atan2(b.y - a.y, b.x - a.x)
                var head = Path()
                head.move(to: b)
                head.addLine(to: CGPoint(x: b.x - 12 * cos(angle - .pi / 6), y: b.y - 12 * sin(angle - .pi / 6)))
                head.move(to: b)
                head.addLine(to: CGPoint(x: b.x - 12 * cos(angle + .pi / 6), y: b.y - 12 * sin(angle + .pi / 6)))
                context.stroke(head, with: .color(.yellow), style: StrokeStyle(lineWidth: 2.5, lineCap: .round))

                context.stroke(Path(ellipseIn: CGRect(x: b.x - 14, y: b.y - 14, width: 28, height: 28)),
                               with: .color(.yellow.opacity(0.9)), lineWidth: 1.5)
            }
        }
        .allowsHitTesting(false)
    }
}

/// A spirit level that stays aligned with the real horizon and turns green when level.
struct LevelIndicator: View {
    @ObservedObject var motion: MotionMonitor

    var body: some View {
        if let roll = motion.rollDegrees {
            let isLevel = abs(roll) <= Thresholds.levelTolerance
            ZStack {
                HStack(spacing: 100) {   // fixed reference ticks
                    Capsule().frame(width: 18, height: 2)
                    Capsule().frame(width: 18, height: 2)
                }
                .foregroundStyle(.white.opacity(0.6))
                Capsule()
                    .frame(width: 96, height: 2)
                    .foregroundStyle(isLevel ? .green : .yellow)
                    .rotationEffect(.degrees(-roll))
            }
            .animation(.easeOut(duration: 0.1), value: roll)
            .allowsHitTesting(false)
        }
    }
}
