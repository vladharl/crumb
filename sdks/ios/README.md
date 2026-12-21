# Crumb for iOS

Add this folder to Xcode as a local package (File > Add Package Dependencies >
Add Local), then:

```swift
import Crumb

let crumb = Crumb.start(baseURL: "https://your-crumb-host")
await crumb.identify(.token { try await api.crumbToken() })  // your server signs it
await crumb.submit(.bug, title: "Checkout spins forever", body: "After I tap Pay")
let mine = try await crumb.myRequests()  // their requests and whose turn it is

// one tap on a screen or feature (lands in Signals)
await crumb.react("Checkout", up: false, comment: "Too many steps")

// a voice note you recorded (AVAudioRecorder, m4a); Crumb transcribes it on Cloud
try await crumb.submitVoice(fileURL: recordingURL)
```

`start` sends what waits when the app becomes active and when the network
comes back. The queue is a JSON file in Application Support.

Tests: `swift test` (runs on macOS and Linux).
