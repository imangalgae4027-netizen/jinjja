Pod::Spec.new do |s|
  s.name           = 'JinjjaNative'
  s.version        = '1.0.0'
  s.summary        = '진짜일까: 폰 안 AI 판별과 글자 읽기'
  s.description    = '폰 안에서 ONNX 모델로 사진·영상 장면을 살펴보고, 애플 Vision으로 화면 글자를 읽어요.'
  s.license        = 'MIT'
  s.author         = 'jinjja'
  s.homepage       = 'https://github.com/expo/expo'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/expo/expo.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # 폰 안에서 AI 모델 돌리기 (무료, 오픈소스)
  s.dependency 'onnxruntime-objc', '~> 1.20'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
end
