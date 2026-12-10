plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "br.com.getsu.contagem"
    compileSdk = 35
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "br.com.getsu.contagem"
        minSdk = 23
        targetSdk = 35
        versionCode = 1
        versionName = "0.1"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    // Leitor de QR dos corredores (mesma biblioteca do MAZI Baixa)
    // core 3.3.0: as versoes novas do zxing core exigem API 24+ (Android 6 = API 23)
    implementation("com.journeyapps:zxing-android-embedded:4.3.0") { isTransitive = false }
    implementation("com.google.zxing:core:3.3.0")
    // O CaptureManager do zxing usa androidx.core.content.ContextCompat (permissao da camera); sem isto o app fecha ao abrir o leitor
    implementation("androidx.core:core:1.13.1")
}
