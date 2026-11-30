// NOT BUILT / NOT TESTED. Requires Android SDK + Gradle + a device/emulator.
pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "AfriTech"
include(":app")
