plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// ShazamKit de Apple (ver más abajo y docs/identificar-audio.md).
val shazamAar = file("libs/shazamkit-android-release.aar")

android {
    namespace = "cr.ticovibes.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "cr.ticovibes.app"
        minSdk = 22 // Fire TV Stick de 1.ª gen. (Fire OS 5)
        targetSdk = 35
        // En GitHub Actions el número sube solo en cada compilación (para el aviso de actualización).
        val run = (System.getenv("GITHUB_RUN_NUMBER") ?: "0").toInt()
        versionCode = 100 + run
        versionName = "0.2.$run"
    }

    // Firma fija de TicoVibes (guardada en los secretos de GitHub). Siempre la misma llave,
    // para que Android acepte instalar cada versión nueva encima de la anterior.
    val keystoreFile = System.getenv("TICOVIBES_KEYSTORE")?.let { file(it) }?.takeIf { it.exists() }
    signingConfigs {
        if (keystoreFile != null) create("ticovibes") {
            storeFile = keystoreFile
            storePassword = System.getenv("TICOVIBES_KEYSTORE_PASSWORD")
            keyAlias = "ticovibes"
            keyPassword = System.getenv("TICOVIBES_KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (keystoreFile != null) signingConfigs.getByName("ticovibes") else signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true; buildConfig = true }
    lint { checkReleaseBuilds = false }

    // ShazamKit (canciones por audio): Apple lo entrega como archivo .aar que no se puede subir al repo público.
    // Si está en app/libs/ (GitHub Actions lo baja del secreto SHAZAMKIT_AAR_URL), se compila con Shazam;
    // si no, con una versión vacía y el botón no sale.
    sourceSets["main"].java.srcDir(if (shazamAar.exists()) "src/shazam/java" else "src/noshazam/java")
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("io.coil-kt:coil-compose:2.7.0")
    implementation("androidx.work:work-runtime-ktx:2.10.0") // avisos al celular (revisa el buzón cada 15 min)

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303") // en las pruebas el org.json de Android es solo el cascarón

    val media3 = "1.5.1"
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-ui:$media3")
    implementation("androidx.media3:media3-exoplayer-hls:$media3") // calidades más bajas (HLS del servidor)
    implementation("androidx.media3:media3-session:$media3")
    // Fire TV / Android TV: fila «Continuar viendo» de la pantalla principal (Watch Next)
    implementation("androidx.tvprovider:tvprovider:1.0.0")
    // Chromecast / Google TV (en Fire TV no hay servicios de Google: el botón no aparece).
    implementation("com.google.android.gms:play-services-cast-framework:22.0.0")
    implementation("androidx.mediarouter:mediarouter:1.7.0")

    if (shazamAar.exists()) {
        implementation(files(shazamAar))
        implementation("com.squareup.okhttp3:okhttp:4.12.0")
        implementation("com.squareup.retrofit2:retrofit:2.11.0")
        implementation("com.squareup.retrofit2:converter-gson:2.11.0")
    }
}
