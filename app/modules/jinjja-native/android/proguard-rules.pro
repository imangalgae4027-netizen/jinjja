# 앱을 만들 때(release) 코드 줄이기(R8)가 켜져 있어요(Expo 기본값).
# ONNX Runtime은 휴대폰 안의 네이티브 코드(JNI)가 자바 클래스와 메서드를 '이름'으로 찾아요.
# 이름이 바뀌거나 지워지면 AI 모델을 처음 돌리는 순간 앱이 꺼져요(java_class == null in GetMethodID).
-keep class ai.onnxruntime.** { *; }
-keepclassmembers class ai.onnxruntime.** { *; }

# 진짜일까 네이티브 코드(오류 기록에서 이름을 알아볼 수 있게, 서비스·바인더도 그대로)
-keep class com.jinjja.nat.** { *; }

# ML Kit 글자 읽기: 안쪽 구성 요소를 이름으로 찾아 만들어요(코드 줄이기에서 지우거나 바꾸지 않게).
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_** { *; }
-keep class com.google.android.libraries.vision.** { *; }
-keep class com.google.android.gms.vision.** { *; }
-keep class com.google.android.odml.** { *; }
-dontwarn com.google.mlkit.**
