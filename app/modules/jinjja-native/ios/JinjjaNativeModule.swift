import ExpoModulesCore

final class NoModelException: Exception {
  override var reason: String { "AI 모델이 아직 없어요." }
}

final class BadImageException: Exception {
  override var reason: String { "사진을 열 수 없어요." }
}

// 아이폰은 운영체제가 다른 앱 화면 보기를 막아서, 자동 살펴보기는 없고 '공유해서 검사'만 해요.
// 검사는 폰 안에서 ONNX 모델과 Vision 글자 읽기로 해요(무료).
public final class JinjjaNativeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("JinjjaNative")

    Events("onAlert", "onMonitor", "onFeedback", "onLearn")

    Function("dataDir") { () -> String in
      let s = Store.dir().absoluteString
      return s.hasSuffix("/") ? s : s + "/"
    }

    AsyncFunction("loadModel") { () throws -> [String: Any] in
      let ok = try Detector.shared.ensure(force: true)
      return ["ok": ok, "dim": Detector.shared.dim]
    }

    AsyncFunction("embed") { (uri: String, rect: [Double]?) throws -> [Double] in
      guard try Detector.shared.ensure(force: false) else { throw NoModelException() }
      let img = try Images.load(uri: uri, maxSide: 2048)
      return try Detector.shared.embed(img, rect: rect)
    }

    AsyncFunction("readText") { (uri: String) throws -> [String] in
      let img = try Images.load(uri: uri, maxSide: 2048)
      return try TextReader.lines(img)
    }

    Function("forgetImage") { () -> Bool in true }

    Function("monitorSupported") { () -> Bool in false }
    Function("watchEnabled") { () -> Bool in false }
    Function("openWatchSettings") { (guide: String?) -> Bool in false }
    Function("openAppInfo") { (guide: String?) -> Bool in false }
    Function("stopWatch") { () -> Bool in false }
    Function("monitorState") { () -> [String: Any] in
      ["running": false, "enabled": false, "reason": "", "since": 0, "scans": 0, "alerts": 0, "model": ""]
    }
    Function("installInfo") { () -> [String: Any] in
      ["installer": "", "sideloaded": false, "sdk": 0, "device": "iPhone"]
    }
    Function("problems") { (since: Double) -> String in "[]" }
    Function("engineState") { () -> [String: Any] in
      ["broken": false, "ocrOff": false, "cfg": 0, "fails": 0, "last": ""]
    }
    AsyncFunction("resetEngine") { () -> Bool in true }
    AsyncFunction("checkEngine") { () -> [String: Any] in
      ["ok": false, "ms": 0, "cos": -1, "error": "ios", "cfg": 0]
    }
    Function("readAlerts") { () -> String in "" }
    Function("takeQueue") { () -> String in "" }
    AsyncFunction("feedback") { (id: String, y: Int) -> Bool in false }
    Function("clearAlerts") { () -> Bool in true }
  }
}
