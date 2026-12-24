# Demo apps

One small orders app per platform, with the Crumb button and screens in it, and UI tests that press through them.

Start the stand-in Crumb first. It keeps everything in memory:

```
node sdks/demo/server.mjs
```

iPhone simulator:

```
xcodebuild test -project sdks/demo/ios/Demo.xcodeproj -scheme Demo -destination 'platform=iOS Simulator,name=iPhone 17'
```

Android emulator:

```
gradle -p sdks/demo/android :app:connectedDebugAndroidTest
```

To use a real workspace, set `CRUMB_URL` and `CRUMB_TOKEN` in the iOS scheme, or edit `Demo.kt`.
