plugins {
    kotlin("jvm")
    `maven-publish`
}

apply(from = "../publish.gradle.kts")

// Bytecode for Java 17 (Android Gradle Plugin 8 needs it), from any newer JDK.
java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
    withSourcesJar()
}

publishing.publications.register<MavenPublication>("release") {
    artifactId = "crumb-core"
    from(components["java"])
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    testImplementation(kotlin("test"))
}

tasks.test {
    useJUnitPlatform()
    // Live test against a running Crumb: CRUMB_TEST_URL + CRUMB_TEST_TOKEN.
    environment("CRUMB_TEST_URL", System.getenv("CRUMB_TEST_URL") ?: "")
    environment("CRUMB_TEST_TOKEN", System.getenv("CRUMB_TEST_TOKEN") ?: "")
    environment("CRUMB_TEST_AUDIO", System.getenv("CRUMB_TEST_AUDIO") ?: "")
}
