import CoreImage
import CoreGraphics

/// A small RGBA copy of the image, rows stored top to bottom.
struct RGBABitmap {
    let width: Int
    let height: Int
    let pixels: [UInt8]

    /// Downscales `image` so its longest side is at most `maxDimension` and reads the pixels.
    static func render(_ image: CIImage, maxDimension: CGFloat, context: CIContext) -> RGBABitmap? {
        let extent = image.extent
        guard extent.width > 0, extent.height > 0, !extent.isInfinite else { return nil }

        let scale = min(1, maxDimension / max(extent.width, extent.height))
        let scaled = image.applyingFilter("CILanczosScaleTransform", parameters: [
            kCIInputScaleKey: scale,
            kCIInputAspectRatioKey: 1.0
        ])
        let width = Int(scaled.extent.width.rounded(.down))
        let height = Int(scaled.extent.height.rounded(.down))
        guard width > 8, height > 8 else { return nil }

        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let bounds = CGRect(x: scaled.extent.minX, y: scaled.extent.minY,
                            width: CGFloat(width), height: CGFloat(height))
        context.render(scaled, toBitmap: &pixels, rowBytes: width * 4, bounds: bounds,
                       format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB))
        return RGBABitmap(width: width, height: height, pixels: pixels)
    }

    /// Rec. 709 luminance per pixel, 0–255.
    func luminance() -> [Float] {
        var luma = [Float](repeating: 0, count: width * height)
        for i in 0..<(width * height) {
            let p = i * 4
            luma[i] = 0.2126 * Float(pixels[p]) + 0.7152 * Float(pixels[p + 1]) + 0.0722 * Float(pixels[p + 2])
        }
        return luma
    }
}

/// Overall tonal and color statistics.
struct ToneStats {
    var meanLuma: Double = 0
    var contrast: Double = 0
    var highlightClip: Double = 0
    var shadowClip: Double = 0
    var topThirdLuma: Double = 0
    var warmth: Double = 0   // > 0 orange/yellow, < 0 blue
    var tint: Double = 0     // > 0 green, < 0 magenta
}

enum ImageMeasure {

    static func tone(_ bitmap: RGBABitmap, luma: [Float]) -> ToneStats {
        let count = Double(luma.count)
        guard count > 0 else { return ToneStats() }

        var sum = 0.0, sumSquares = 0.0
        var bright = 0, dark = 0
        var midR = 0.0, midG = 0.0, midB = 0.0, midY = 0.0, midCount = 0.0
        var topSum = 0.0
        let topLimit = bitmap.width * (bitmap.height / 3)

        for i in 0..<luma.count {
            let y = Double(luma[i])
            sum += y
            sumSquares += y * y
            if y >= 250 { bright += 1 }
            if y <= 5 { dark += 1 }
            if i < topLimit { topSum += y }
            if y > 40 && y < 220 {
                let p = i * 4
                midR += Double(bitmap.pixels[p])
                midG += Double(bitmap.pixels[p + 1])
                midB += Double(bitmap.pixels[p + 2])
                midY += y
                midCount += 1
            }
        }

        var stats = ToneStats()
        stats.meanLuma = sum / count
        stats.contrast = sqrt(max(0, sumSquares / count - stats.meanLuma * stats.meanLuma))
        stats.highlightClip = Double(bright) / count
        stats.shadowClip = Double(dark) / count
        stats.topThirdLuma = topLimit > 0 ? topSum / Double(topLimit) : stats.meanLuma
        if midCount > 100, midY > 0 {
            stats.warmth = (midR - midB) / midY
            stats.tint = (midG - (midR + midB) / 2) / midY
        }
        return stats
    }

    /// Converts a normalized top-left rect into a clamped pixel range.
    private static func pixelRange(_ rect: CGRect, width: Int, height: Int)
        -> (x0: Int, x1: Int, y0: Int, y1: Int)? {
        let x0 = max(0, Int(rect.minX * CGFloat(width)))
        let x1 = min(width, Int(rect.maxX * CGFloat(width)))
        let y0 = max(0, Int(rect.minY * CGFloat(height)))
        let y1 = min(height, Int(rect.maxY * CGFloat(height)))
        guard x1 - x0 >= 4, y1 - y0 >= 4 else { return nil }
        return (x0, x1, y0, y1)
    }

    /// Mean luminance inside a normalized top-left rect.
    static func meanLuma(_ luma: [Float], width: Int, height: Int, in rect: CGRect) -> Double? {
        guard let r = pixelRange(rect, width: width, height: height) else { return nil }
        var sum = 0.0
        for y in r.y0..<r.y1 {
            for x in r.x0..<r.x1 { sum += Double(luma[y * width + x]) }
        }
        return sum / Double((r.x1 - r.x0) * (r.y1 - r.y0))
    }

    /// Variance of the Laplacian — a standard focus measure. Higher is sharper.
    /// Measured on the subject only, so an intentionally blurred background doesn't count against you.
    static func sharpness(_ luma: [Float], width: Int, height: Int,
                          in rect: CGRect = CGRect(x: 0, y: 0, width: 1, height: 1)) -> Double {
        guard let r = pixelRange(rect, width: width, height: height),
              r.x1 - r.x0 >= 8, r.y1 - r.y0 >= 8 else { return 0 }
        var sum = 0.0, sumSquares = 0.0, n = 0.0
        for y in (r.y0 + 1)..<(r.y1 - 1) {
            let row = y * width
            for x in (r.x0 + 1)..<(r.x1 - 1) {
                let i = row + x
                let lap = Double(4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - width] - luma[i + width])
                sum += lap
                sumSquares += lap * lap
                n += 1
            }
        }
        guard n > 0 else { return 0 }
        let mean = sum / n
        return sumSquares / n - mean * mean
    }
}
