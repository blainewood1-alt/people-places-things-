import AVFoundation
import CoreImage
import CoreMotion
import SwiftUI

/// Runs the back camera and analyzes about two frames per second.
final class CameraService: NSObject, ObservableObject {
    enum Status: Equatable {
        case starting, running, unauthorized, unavailable
    }

    @Published private(set) var status: Status = .starting
    @Published private(set) var report: SceneReport?
    /// Score smoothed over recent frames so the verdict doesn't flicker.
    @Published private(set) var smoothedScore: Double = 0

    let session = AVCaptureSession()
    let motion = MotionMonitor()

    private let sessionQueue = DispatchQueue(label: "SceneCoach.session")
    private let videoQueue = DispatchQueue(label: "SceneCoach.video", qos: .userInitiated)
    private let analyzer = SceneAnalyzer()
    private var isConfigured = false            // sessionQueue only
    private var lastAnalysis = Date.distantPast // videoQueue only
    private let analysisInterval: TimeInterval = 0.5

    func start() {
        motion.start()
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            sessionQueue.async { self.configureAndRun() }
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                if granted {
                    self.sessionQueue.async { self.configureAndRun() }
                } else {
                    self.publish(status: .unauthorized)
                }
            }
        default:
            publish(status: .unauthorized)
        }
    }

    func stop() {
        motion.stop()
        sessionQueue.async {
            if self.session.isRunning { self.session.stopRunning() }
        }
    }

    // MARK: Setup (sessionQueue)

    private func configureAndRun() {
        if !isConfigured {
            guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                  let input = try? AVCaptureDeviceInput(device: device) else {
                publish(status: .unavailable)   // e.g. the Simulator
                return
            }
            session.beginConfiguration()
            session.sessionPreset = .photo      // 4:3, like the Camera app's photo mode
            if session.canAddInput(input) { session.addInput(input) }

            let output = AVCaptureVideoDataOutput()
            output.alwaysDiscardsLateVideoFrames = true
            output.setSampleBufferDelegate(self, queue: videoQueue)
            if session.canAddOutput(output) { session.addOutput(output) }
            // Deliver frames upright for a phone held in portrait.
            if let connection = output.connection(with: .video), connection.isVideoRotationAngleSupported(90) {
                connection.videoRotationAngle = 90
            }
            session.commitConfiguration()
            isConfigured = true
        }
        if !session.isRunning { session.startRunning() }
        publish(status: .running)
    }

    private func publish(status: Status) {
        DispatchQueue.main.async { self.status = status }
    }
}

extension CameraService: AVCaptureVideoDataOutputSampleBufferDelegate {
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
                       from connection: AVCaptureConnection) {
        let now = Date()
        guard now.timeIntervalSince(lastAnalysis) >= analysisInterval,
              let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        lastAnalysis = now

        let report = analyzer.analyze(image: CIImage(cvPixelBuffer: pixelBuffer), live: motion.snapshot())
        DispatchQueue.main.async {
            self.report = report
            let score = Double(report.score)
            self.smoothedScore = self.smoothedScore == 0 ? score : self.smoothedScore * 0.6 + score * 0.4
        }
    }
}

/// Reads the gyroscope / accelerometer for a spirit level and shake detection.
final class MotionMonitor: ObservableObject {
    /// Roll for the on-screen level; nil when the phone is lying flat.
    @Published private(set) var rollDegrees: Double?

    private let manager = CMMotionManager()
    private let queue = OperationQueue()
    private let lock = NSLock()
    private var latest = LiveContext()

    func start() {
        guard manager.isDeviceMotionAvailable, !manager.isDeviceMotionActive else { return }
        manager.deviceMotionUpdateInterval = 1.0 / 30
        manager.startDeviceMotionUpdates(to: queue) { [weak self] motion, _ in
            guard let self, let motion else { return }
            let g = motion.gravity
            var roll: Double?
            if abs(g.z) < 0.75 {   // phone is reasonably upright
                let degrees = atan2(g.x, -g.y) * 180 / .pi
                if abs(degrees) < 45 { roll = degrees }
            }
            let r = motion.rotationRate
            let rate = sqrt(r.x * r.x + r.y * r.y + r.z * r.z)

            self.lock.lock()
            self.latest.rollDegrees = roll
            self.latest.shake = self.latest.shake * 0.85 + rate * 0.15
            self.lock.unlock()

            DispatchQueue.main.async { self.rollDegrees = roll }
        }
    }

    func stop() {
        manager.stopDeviceMotionUpdates()
    }

    func snapshot() -> LiveContext {
        lock.lock()
        defer { lock.unlock() }
        return latest
    }
}

/// Shows the live camera feed.
struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.backgroundColor = .black
        view.previewLayer.session = session
        view.previewLayer.videoGravity = .resizeAspectFill
        return view
    }

    func updateUIView(_ uiView: PreviewView, context: Context) {}
}
