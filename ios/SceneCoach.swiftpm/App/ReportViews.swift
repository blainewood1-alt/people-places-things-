import SwiftUI

/// "Good — take it" / "Not yet" pill with the score.
struct VerdictBadge: View {
    let score: Int
    var sceneType: SceneType?

    var body: some View {
        let verdict = Verdict(score: score)
        HStack(spacing: 8) {
            Image(systemName: verdict.symbol)
            Text(verdict.label).fontWeight(.semibold)
            Text("\(score)")
                .monospacedDigit()
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(.black.opacity(0.25), in: Capsule())
            if let sceneType {
                Image(systemName: sceneType.symbol).opacity(0.8)
            }
        }
        .font(.subheadline)
        .foregroundStyle(.black)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(verdict.color, in: Capsule())
        .animation(.easeInOut, value: verdict.label)
    }
}

/// One suggestion, compact enough to sit over the viewfinder.
struct IssueCard: View {
    let issue: Issue

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: issue.category.symbol)
                .font(.title3)
                .foregroundStyle(.yellow)
                .frame(width: 26)
            VStack(alignment: .leading, spacing: 2) {
                Text(issue.title).font(.subheadline.weight(.semibold))
                Text(issue.advice).font(.caption).foregroundStyle(.secondary).lineLimit(3)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
    }
}

/// The full breakdown: problems, what's working, tips, and raw numbers.
struct ReportView: View {
    let report: SceneReport

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack {
                VerdictBadge(score: report.score)
                Spacer()
                Label(report.sceneType.rawValue, systemImage: report.sceneType.symbol)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            if report.issues.isEmpty {
                section("How to improve") {
                    Text("Nothing to fix — take the shot.").foregroundStyle(.secondary)
                }
            } else {
                section("How to improve") {
                    ForEach(report.issues) { issue in
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: issue.category.symbol)
                                .foregroundStyle(.yellow)
                                .frame(width: 24)
                            VStack(alignment: .leading, spacing: 3) {
                                HStack {
                                    Text(issue.title).fontWeight(.semibold)
                                    Spacer()
                                    Text("−\(issue.penalty)").font(.caption).foregroundStyle(.secondary)
                                }
                                Text(issue.advice).font(.callout).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }

            if !report.strengths.isEmpty {
                section("What's working") {
                    ForEach(report.strengths, id: \.self) { item in
                        Label(item, systemImage: "checkmark.circle.fill")
                            .symbolRenderingMode(.multicolor)
                    }
                }
            }

            section("Try this (\(report.sceneType.rawValue.lowercased()))") {
                ForEach(report.tips, id: \.self) { tip in
                    Label(tip, systemImage: "lightbulb")
                }
            }

            section("Measurements") {
                let m = report.metrics
                Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                    metric("Brightness", "\(Int(m.brightness / 2.55))%")
                    metric("Contrast", String(format: "%.0f", m.contrast))
                    metric("Sharpness", String(format: "%.0f", m.sharpness))
                    metric("Blown highlights", String(format: "%.1f%%", m.highlightClip * 100))
                    metric("Black shadows", String(format: "%.1f%%", m.shadowClip * 100))
                    metric("Warmth", String(format: "%+.2f", m.warmth))
                }
                .font(.callout.monospacedDigit())
            }
        }
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title.uppercased()).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            content()
        }
    }

    private func metric(_ name: String, _ value: String) -> some View {
        GridRow {
            Text(name).foregroundStyle(.secondary)
            Text(value)
        }
    }
}

/// A photo picked from the library, with its analysis.
struct ReviewedPhoto: Identifiable {
    let id = UUID()
    let image: UIImage
    let report: SceneReport
}

/// Shows a still image (from the library, or a frozen camera frame) with overlays and the full report.
struct PhotoReviewView: View {
    let image: UIImage?
    let report: SceneReport
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFit()
                            .overlay { AnalysisOverlay(report: report) }
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                    ReportView(report: report)
                }
                .padding()
            }
            .navigationTitle(image == nil ? "Current scene" : "Photo review")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
