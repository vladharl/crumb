plugins {
    id("com.android.library")
    kotlin("android")
    `maven-publish`
}

apply(from = "../publish.gradle.kts")

android {
    namespace = "com.crumb.sdk.android"
    compileSdk = 34
    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    publishing { singleVariant("release") { withSourcesJar() } }
}

afterEvaluate {
    publishing.publications.register<MavenPublication>("release") {
        artifactId = "crumb-android"
        from(components["release"])
    }
}

dependencies {
    api(project(":crumb-core"))
}
