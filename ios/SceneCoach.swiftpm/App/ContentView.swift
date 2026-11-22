import PhotosUI
import SwiftUI

@main
struct SceneCoachApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
                .preferredColorScheme(.dark)
        }
    }
}

struct ContentView: View {
    @StateObject private var camera = CameraService()
    @Environment(\.scenePhase) private var scenePhase

    @State private var showGrid = true
    @State private var showDetails = false
    @State private var detailsSnapshot: SceneReport?
    @State private var pickerItem: PhotosPickerItem?
    @State private var reviewed: ReviewedPhoto?
    @State private var isAnalyzingPhoto = false

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            VStack(spacing: 16) {
                viewfinder
                controls
            }
        }
        .onAppear { camera.start() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { camera.start() } else if phase == .background { camera.stop() }
        }
        .onChange(of: pickerItem) { _, item in analyzePicked(item) }
        .sheet(item: $reviewed) { photo in
            PhotoReviewView(image: photo.image, report: photo.report)
        }
        .sheet(isPresented: $showDetails) {
            PhotoReviewView(image: nil, report: detailsSnapshot ?? .empty)
        }
    }

    // MARK: Viewfinder

    private var viewfinder: some View {
        ZStack {
            switch camera.status {
            case .running, .starting:
                CameraPreview(session: camera.session)
                AnalysisOverlay(report: camera.report, showGrid: showGrid)
                LevelIndicator(motion: camera.motion)
            case .unauthorized:
                placeholder("Camera access is off",
                            "Turn it on in Settings › SceneCoach › Camera, or analyze a photo from your library.")
            case .unavailable:
                placeholder("No camera available",
                            "Pick a photo from your library to analyze it. (The Simulator has no camera.)")
            }
        }
        .aspectRatio(3.0 / 4.0, contentMode: .fit)
        .clipped()
        .overlay(alignment: .top) {
            if let report = camera.report, camera.status == .running {
                VerdictBadge(score: Int(camera.smoothedScore.rounded()), sceneType: report.sceneType)
                    .padding(.top, 12)
            }
        }
        .overlay(alignment: .bottom) {
            if let report = camera.report, camera.status == .running {
                VStack(spacing: 8) {
                    ForEach(report.issues.prefix(2)) { IssueCard(issue: $0) }
                }
                .padding(10)
                .animation(.easeInOut(duration: 0.25), value: report.issues.map(\.id))
            }
        }
    }

    private func placeholder(_ title: String, _ message: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: "camera.metering.unknown").font(.system(size: 44))
            Text(title).font(.headline)
            Text(message).font(.callout).multilineTextAlignment(.center).foregroundStyle(.secondary)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(white: 0.08))
    }

    // MARK: Controls

    private var controls: some View {
        HStack {
            Button {
                showGrid.toggle()
            } label: {
                Image(systemName: showGrid ? "grid" : "square")
                    .font(.title2)
                    .frame(width: 56, height: 56)
            }
            .accessibilityLabel(showGrid ? "Hide grid" : "Show grid")

            Spacer()

            // Freeze the current analysis and show the full breakdown.
            Button {
                detailsSnapshot = camera.report
                showDetails = true
            } label: {
                ZStack {
                    Circle().stroke(.white, lineWidth: 4).frame(width: 74, height: 74)
                    Circle()
                        .fill(Verdict(score: Int(camera.smoothedScore.rounded())).color)
                        .frame(width: 60, height: 60)
                    Image(systemName: "text.magnifyingglass").font(.title2).foregroundStyle(.black)
                }
            }
            .disabled(camera.report == nil)
            .accessibilityLabel("Show full analysis")

            Spacer()

            PhotosPicker(selection: $pickerItem, matching: .images) {
                Group {
                    if isAnalyzingPhoto {
                        ProgressView()
                    } else {
                        Image(systemName: "photo.on.rectangle").font(.title2)
                    }
                }
                .frame(width: 56, height: 56)
            }
            .accessibilityLabel("Analyze a photo from your library")
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 32)
    }

    private func analyzePicked(_ item: PhotosPickerItem?) {
        guard let item else { return }
        isAnalyzingPhoto = true
        Task { @MainActor in
            defer {
                isAnalyzingPhoto = false
                pickerItem = nil
            }
            guard let data = try? await item.loadTransferable(type: Data.self),
                  let image = UIImage(data: data) else { return }
            let report = await Task.detached(priority: .userInitiated) {
                SceneAnalyzer().analyze(uiImage: image)
            }.value
            reviewed = ReviewedPhoto(image: image, report: report)
        }
    }
}
