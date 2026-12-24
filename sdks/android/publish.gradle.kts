// What Maven Central wants from both modules: names, a license, sources, a
// javadoc jar and signatures. `gradle publish` fills build/maven, and
// .github/workflows/sdk-release.yml uploads that folder.
apply(plugin = "signing")

group = "io.github.vladharl"
version = "0.2.0"

val docs = tasks.register<Jar>("docsJar") {
    archiveClassifier.set("javadoc")
    from(file("../README.md"))
}

configure<PublishingExtension> {
    repositories { maven { name = "build"; url = uri("${rootDir}/build/maven") } }
    publications.withType<MavenPublication>().configureEach {
        artifact(docs)
        pom {
            name.set("Crumb for Android")
            description.set("Crumb feedback for Android apps: ready-made screens, screenshots, replies, voice notes and an offline queue.")
            url.set("https://github.com/vladharl/crumb")
            licenses { license { name.set("MIT"); url.set("https://github.com/vladharl/crumb/blob/main/sdks/LICENSE") } }
            developers { developer { id.set("vladharl"); organization.set("Localhost Labs LLC") } }
            scm { url.set("https://github.com/vladharl/crumb"); connection.set("scm:git:https://github.com/vladharl/crumb.git") }
        }
    }
}

System.getenv("SIGNING_KEY")?.takeIf { it.isNotBlank() }?.let { key ->
    configure<SigningExtension> {
        useInMemoryPgpKeys(key, System.getenv("SIGNING_PASSWORD"))
        sign(extensions.getByType<PublishingExtension>().publications)
    }
}
