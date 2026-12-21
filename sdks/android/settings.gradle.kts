rootProject.name = "crumb-android"

pluginManagement {
    repositories {
        mavenCentral()
        gradlePluginPortal()
        google()
    }
}

dependencyResolutionManagement {
    repositories {
        mavenCentral()
        google()
    }
}

// crumb-core is plain Kotlin (JVM): the queue, the API calls, the rules.
// crumb is the Android library around it. It needs the Android SDK, so it is
// left out where there is none (CI for the core, a plain JDK machine).
include(":crumb-core")
if (System.getenv("ANDROID_HOME") != null || System.getenv("ANDROID_SDK_ROOT") != null || file("local.properties").exists()) {
    include(":crumb")
}
