import Foundation
import UIKit
import Vision
import onnxruntime_objc

// 앱 전용 폴더: Documents/jinjja/ (model.onnx, model.json, head.json …)
enum Store {
  static func dir() -> URL {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let d = docs.appendingPathComponent("jinjja", isDirectory: true)
    try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    return d
  }

  static func stamp(_ url: URL) -> String {
    guard let a = try? FileManager.default.attributesOfItem(atPath: url.path) else { return "" }
    let size = (a[.size] as? NSNumber)?.int64Value ?? 0
    let time = (a[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
    return "\(size)-\(time)"
  }
}

struct Spec {
  let input: String
  let output: String
  let size: Int
  let mean: [Double]
  let std: [Double]
  let dim: Int
}

enum Images {
  // 사진을 열어 회전 정보를 반영하고, 긴 변이 maxSide를 넘으면 줄여요.
  static func load(uri: String, maxSide: CGFloat) throws -> CGImage {
    let url: URL
    if uri.hasPrefix("file://"), let u = URL(string: uri) {
      url = u
    } else {
      url = URL(fileURLWithPath: uri)
    }
    guard let data = try? Data(contentsOf: url), let ui = UIImage(data: data) else {
      throw BadImageException()
    }
    let pw = ui.size.width * ui.scale
    let ph = ui.size.height * ui.scale
    let s = min(1.0, maxSide / max(pw, ph, 1))
    let w = max(1, Int((pw * s).rounded()))
    let h = max(1, Int((ph * s).rounded()))
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = 1
    fmt.opaque = true
    let out = UIGraphicsImageRenderer(size: CGSize(width: w, height: h), format: fmt).image { _ in
      ui.draw(in: CGRect(x: 0, y: 0, width: w, height: h))
    }
    guard let cg = out.cgImage else { throw BadImageException() }
    return cg
  }

  // RGBA 8비트 픽셀(메모리 순서 R, G, B, A)
  static func rgba(_ cg: CGImage) -> ([UInt8], Int, Int) {
    let w = cg.width
    let h = cg.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let info = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    buf.withUnsafeMutableBytes { ptr in
      if let ctx = CGContext(data: ptr.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                             space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: info) {
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
      }
    }
    return (buf, w, h)
  }
}

// app/src/core/prep.ts와 같은 순서: 영역 → 가운데 정사각형 → 상자 평균 k배 → 쌍선형 → 정규화(CHW)
enum Prep {
  static func jsRound(_ x: Double) -> Int { Int((x + 0.5).rounded(.down)) }

  static func run(_ px: [UInt8], _ width: Int, _ height: Int, _ s: Spec, _ rect: [Double]?) -> [Float] {
    var rx = 0, ry = 0, rw = width, rh = height
    if let r = rect, r.count == 4 {
      rx = min(width - 1, max(0, jsRound(r[0] * Double(width))))
      ry = min(height - 1, max(0, jsRound(r[1] * Double(height))))
      rw = max(1, min(width - rx, jsRound(r[2] * Double(width))))
      rh = max(1, min(height - ry, jsRound(r[3] * Double(height))))
    }
    let side = min(rw, rh)
    let x0 = rx + (rw - side) / 2
    let y0 = ry + (rh - side) / 2
    let size = s.size
    let k = max(1, side / size)
    let m = side / k
    var red = [Double](repeating: 0, count: m * m * 3)
    let inv = 1.0 / Double(k * k)
    for i in 0..<m {
      for j in 0..<m {
        var sr = 0.0, sg = 0.0, sb = 0.0
        for dy in 0..<k {
          var p = ((y0 + i * k + dy) * width + (x0 + j * k)) * 4
          for _ in 0..<k {
            sr += Double(px[p]); sg += Double(px[p + 1]); sb += Double(px[p + 2])
            p += 4
          }
        }
        let o = (i * m + j) * 3
        red[o] = sr * inv; red[o + 1] = sg * inv; red[o + 2] = sb * inv
      }
    }
    var out = [Float](repeating: 0, count: 3 * size * size)
    let scale = Double(m) / Double(size)
    let plane = size * size
    for oy in 0..<size {
      let sy = min(Double(m - 1), max(0, (Double(oy) + 0.5) * scale - 0.5))
      let y1 = Int(sy.rounded(.down)), y2 = min(y1 + 1, m - 1), fy = sy - Double(y1)
      for ox in 0..<size {
        let sx = min(Double(m - 1), max(0, (Double(ox) + 0.5) * scale - 0.5))
        let x1 = Int(sx.rounded(.down)), x2 = min(x1 + 1, m - 1), fx = sx - Double(x1)
        for c in 0..<3 {
          let a = red[(y1 * m + x1) * 3 + c], b = red[(y1 * m + x2) * 3 + c]
          let d = red[(y2 * m + x1) * 3 + c], e = red[(y2 * m + x2) * 3 + c]
          let top = a * (1 - fx) + b * fx
          let bottom = d * (1 - fx) + e * fx
          let v = top * (1 - fy) + bottom * fy
          out[c * plane + oy * size + ox] = Float((v / 255.0 - s.mean[c]) / s.std[c])
        }
      }
    }
    return out
  }
}

final class Detector {
  static let shared = Detector()
  private let lock = NSLock()
  private var env: ORTEnv?
  private var session: ORTSession?
  private var spec: Spec?
  private var stamp = ""

  var dim: Int {
    lock.lock(); defer { lock.unlock() }
    return spec?.dim ?? 0
  }

  // 모델 파일이 바뀌었으면 다시 읽어요. 준비되면 true
  func ensure(force: Bool) throws -> Bool {
    lock.lock(); defer { lock.unlock() }
    let dir = Store.dir()
    let model = dir.appendingPathComponent("model.onnx")
    let specURL = dir.appendingPathComponent("model.json")
    let fm = FileManager.default
    guard fm.fileExists(atPath: model.path), fm.fileExists(atPath: specURL.path) else {
      session = nil
      spec = nil
      return false
    }
    let st = Store.stamp(model) + "|" + Store.stamp(specURL)
    if !force, session != nil, st == stamp { return true }
    let data = try Data(contentsOf: specURL)
    guard let j = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let input = j["input"] as? String, let output = j["output"] as? String,
          let size = (j["size"] as? NSNumber)?.intValue, let dim = (j["dim"] as? NSNumber)?.intValue,
          let mean = (j["mean"] as? [NSNumber])?.map({ $0.doubleValue }), mean.count == 3,
          let std = (j["std"] as? [NSNumber])?.map({ $0.doubleValue }), std.count == 3 else {
      throw NoModelException()
    }
    let e = try env ?? ORTEnv(loggingLevel: .warning)
    let opts = try ORTSessionOptions()
    try opts.setIntraOpNumThreads(2)
    try opts.setGraphOptimizationLevel(.all)
    session = try ORTSession(env: e, modelPath: model.path, sessionOptions: opts)
    env = e
    spec = Spec(input: input, output: output, size: size, mean: mean, std: std, dim: dim)
    stamp = st
    return true
  }

  // 사진 → 길이 1로 맞춘 요약값
  func embed(_ cg: CGImage, rect: [Double]?) throws -> [Double] {
    lock.lock()
    let s = spec
    let sess = session
    lock.unlock()
    guard let s = s, let sess = sess else { throw NoModelException() }
    let (px, w, h) = Images.rgba(cg)
    var input = Prep.run(px, w, h, s, rect)
    let data = NSMutableData(bytes: &input, length: input.count * MemoryLayout<Float>.size)
    let shape: [NSNumber] = [1, 3, NSNumber(value: s.size), NSNumber(value: s.size)]
    let tensor = try ORTValue(tensorData: data, elementType: .float, shape: shape)
    let outs = try sess.run(withInputs: [s.input: tensor], outputNames: [s.output], runOptions: nil)
    guard let out = outs[s.output] else { throw NoModelException() }
    let raw = try out.tensorData() as Data
    let floats: [Float] = raw.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
    var n = 0.0
    for v in floats { n += Double(v) * Double(v) }
    let norm = n > 0 ? n.squareRoot() : 1
    return floats.map { Double($0) / norm }
  }
}

// 화면 글자 읽기: 애플 Vision(한국어·영어). 휴대폰 안에서만 돌아요.
enum TextReader {
  static func lines(_ cg: CGImage) throws -> [String] {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = true
    req.recognitionLanguages = ["ko-KR", "en-US"]
    try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
    return (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  }
}
