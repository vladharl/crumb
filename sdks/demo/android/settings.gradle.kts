rootProject.name = "crumb-demo"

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

include(":app", ":crumb", ":crumb-core")
project(":crumb").projectDir = file("../../android/crumb")
project(":crumb-core").projectDir = file("../../android/crumb-core")
