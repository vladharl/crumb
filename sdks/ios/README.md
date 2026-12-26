# Crumb for iOS

In Xcode: File > Add Package Dependencies, then paste
`https://github.com/vladharl/crumb`. Or add this folder with Add Local. iOS 15+.

```swift
import Crumb

// once, at launch
let crumb = Crumb.start(baseURL: "https://your-crumb-host")
// after sign-in: your server signs it
await crumb.identify(.token { try await api.crumbToken() })
```

## The screens

```swift
CrumbButton()                  // SwiftUI: a button with a dot when your team answered
CrumbUI.open()                 // their requests
CrumbUI.openForm()             // straight to the form
CrumbUI.openRequest("FB-12")
```

They use the color you picked in Crumb, and follow dark mode, text size and
the app's language. To change that: `CrumbUI.accent = "#5B2EE5"`,
`CrumbUI.language = "fr"`.

The form offers a picture of the screen under it, and sends it only when the
customer adds it. `CrumbUI.offerScreenshot = false` turns this off.

For voice notes, add `NSMicrophoneUsageDescription` to your Info.plist. Crumb
turns the recording into a filled-in form, and the customer checks it and
sends. The microphone shows only when your workspace can read recordings.

## Push notifications

With [Firebase set up](../README.md#push-notifications):

```swift
// MessagingDelegate, and again after sign-in
func messaging(_ m: Messaging, didReceiveRegistrationToken token: String?) {
    if let token { Task { try? await crumb.registerPush(token) } }
}
// UNUserNotificationCenterDelegate: the customer tapped it
if let id = response.notification.request.content.userInfo["crumb_request"] as? String { CrumbUI.openRequest(id) }
// at sign-out, before identify(nil)
try? await crumb.unregisterPush(token)
```

## Your own screens

```swift
await crumb.submit(.bug, title: "Checkout spins forever", body: "After I tap Pay",
                   files: [FileInput(url: screenshotURL)])
let mine = try await crumb.myRequests()        // their requests, unread ones marked
let thread = try await crumb.thread("FB-12")   // the messages; marks them read
try await crumb.reply("FB-12", body: "Yes, also with half of it.")

// one tap on a screen or feature (shows in Reports, All feedback)
await crumb.react("Checkout", up: false, comment: "Too many steps")

// a recording (m4a): read it into a form, or send it as it is
let draft = try await crumb.voiceDraft(fileURL: recordingURL)
try await crumb.submitVoice(fileURL: recordingURL)
```

`start` sends what waits when the app becomes active and when the network
comes back. The queue is a JSON file in Application Support.

Tests: `swift test` (runs on macOS and Linux).
