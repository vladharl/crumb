# Crumb for Android

Copy `crumb-core` and `crumb` into your project, include them in
`settings.gradle.kts`, add `implementation(project(":crumb"))`, then in
`Application.onCreate`:

```kotlin
val crumb = CrumbAndroid.start(this, "https://your-crumb-host")
crumb.identify(Identity.Token { api.crumbToken() })  // your server signs it; runs off the main thread
crumb.submit(FeedbackType.BUG, "Order screen freezes", "After the tablet reconnects")

// one tap on a screen or feature (lands in Signals)
crumb.react("Checkout", up = false, comment = "Too many steps")

// a voice note you recorded (MediaRecorder, MPEG_4 + AAC); Crumb transcribes it on Cloud
crumb.submitVoice(recordingFile)
```

`myRequests()` blocks, so call it off the main thread. Reports wait in
`crumb-queue.json` in the app's private files and are sent at start, when an
activity comes to the front and when the network comes back.

`crumb-core` is plain Kotlin and also works in any JVM app.
Tests: `gradle :crumb-core:test`.
