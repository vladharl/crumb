plugins {
    kotlin("jvm") version "2.0.21" apply false
    kotlin("android") version "2.0.21" apply false
    // Same classloader as the Kotlin plugin, or kotlin("android") cannot see AGP classes.
    id("com.android.library") version "8.7.3" apply false
}
