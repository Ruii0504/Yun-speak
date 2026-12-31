plugins {
  id("com.android.application")
}

android {
  namespace = "com.qingshuo.mic"
  compileSdk = 34

  defaultConfig {
    applicationId = "com.qingshuo.mic"
    minSdk = 24
    targetSdk = 34
    versionCode = 14
    versionName = "1.0.1"
    testInstrumentationRunner = "android.test.InstrumentationTestRunner"
  }

  // Release signing is explicit. With no key configured assembleRelease emits an unsigned APK.
  val releaseKey = System.getenv("QINGSHUO_KEYSTORE")
  val releaseStorePassword = System.getenv("QINGSHUO_KEYSTORE_PASSWORD")
  val releaseAlias = System.getenv("QINGSHUO_KEY_ALIAS")
  val releaseKeyPassword = System.getenv("QINGSHUO_KEY_PASSWORD")
  val canSign = listOf(releaseKey, releaseStorePassword, releaseAlias, releaseKeyPassword).all { !it.isNullOrBlank() }
  if (canSign) {
    signingConfigs.create("productRelease") {
      storeFile = file(releaseKey!!)
      storePassword = releaseStorePassword
      keyAlias = releaseAlias
      keyPassword = releaseKeyPassword
    }
  }
  buildTypes {
    release {
      isMinifyEnabled = false
      if (canSign) signingConfig = signingConfigs.getByName("productRelease")
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
}

dependencies {
  // Device-only regression uses SDK-provided legacy test libraries; no new Maven download.
  androidTestCompileOnly(files("${android.sdkDirectory}/platforms/android-34/optional/android.test.base.jar",
      "${android.sdkDirectory}/platforms/android-34/optional/android.test.runner.jar"))
  // 对齐传递依赖里的 kotlin-stdlib 版本，避免 jdk7/jdk8 拆分包与新版重复类
  implementation(platform("org.jetbrains.kotlin:kotlin-bom:1.8.22"))
  implementation("androidx.appcompat:appcompat:1.7.0")
  implementation("androidx.core:core:1.13.0")
  implementation("androidx.webkit:webkit:1.10.0")
  implementation("com.squareup.okhttp3:okhttp:4.12.0")
  implementation("com.journeyapps:zxing-android-embedded:4.3.0")
}

dependencyLocking { lockAllConfigurations() }
