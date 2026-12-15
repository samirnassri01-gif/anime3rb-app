// Anime3rb - Android app. The root build declares the two plugins and applies
// none of them; app/build.gradle.kts applies both.
plugins {
    id("com.android.application") version "8.7.3" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}
