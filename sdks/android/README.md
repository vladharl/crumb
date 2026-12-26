# Crumb for Android

Copy `crumb-core` and `crumb` into your project, include them in
`settings.gradle.kts` and add `implementation(project(":crumb"))`. minSdk 24.
Then in `Application.onCreate`:

```kotlin
val crumb = CrumbAndroid.start(this, "https://your-crumb-host")
// after sign-in: your server signs it; runs off the main thread
crumb.identify(Identity.Token { api.crumbToken() })
```

## The screens

```kotlin
CrumbButton(context)                      // a View with a dot when your team answered
AndroidView({ CrumbButton(it) })          // the same in Compose
CrumbUi.open(activity)                    // their requests
CrumbUi.openForm(activity)                // straight to the form
CrumbUi.openRequest(activity, "FB-12")
```

They use the color you picked in Crumb, and follow dark mode, text size and
the phone's language. To change that: `CrumbUi.accent = "#5B2EE5"`,
`CrumbUi.language = "fr"`.

The form offers a picture of the screen under it, and sends it only when the
customer adds it. `CrumbUi.offerScreenshot = false` turns this off. A window
with `FLAG_SECURE` is never copied.

For voice notes, add `<uses-permission android:name="android.permission.RECORD_AUDIO" />`
to your manifest. Crumb turns the recording into a filled-in form, and the
customer checks it and sends. The microphone shows only when your workspace
can read recordings.

## Push notifications

With [Firebase set up](../README.md#push-notifications):

```kotlin
// after sign-in, and in FirebaseMessagingService.onNewToken; off the main thread
crumb.registerPush(token)
// in your launcher activity: the customer tapped it
intent.getStringExtra("crumb_request")?.let { CrumbUi.openRequest(this, it) }
// at sign-out, before identify(null)
crumb.unregisterPush(token)
```

Android 13 and newer ask the customer for `POST_NOTIFICATIONS`.

## Your own screens

```kotlin
crumb.submit(FeedbackType.BUG, "Order screen freezes", "After the tablet reconnects",
    files = listOf(FileInput(screenshot)))

// one tap on a screen or feature (shows in Reports, All feedback)
crumb.react("Checkout", up = false, comment = "Too many steps")

// these wait for the network, so call them off the main thread
val mine = crumb.myRequests()          // their requests, unread ones marked
val thread = crumb.thread("FB-12")     // the messages; marks them read
crumb.reply("FB-12", "Yes, also with half of it.")

// a recording (MPEG_4 + AAC): read it into a form, or send it as it is
val draft = crumb.voiceDraft(recording)
crumb.submitVoice(recording)
```

Reports wait in `crumb-queue.json` in the app's private files and are sent at
start, when an activity comes to the front and when the network comes back.

`crumb-core` is plain Kotlin and also works in any JVM app.
Tests: `gradle :crumb-core:test`.
