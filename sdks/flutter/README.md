# Crumb for Flutter

```sh
flutter pub add crumb_flutter path_provider
```

Flutter 3.35+, iOS and Android.

```dart
import 'package:crumb_flutter/crumb_flutter.dart';
import 'package:path_provider/path_provider.dart';

final crumb = Crumb(
  baseUrl: 'https://your-crumb-host',
  storage: CrumbFileStorage(await getApplicationSupportDirectory()), // path_provider
  context: CrumbDeviceContext.current(appVersion: '4.2.1'),
);
crumb.identify(CrumbIdentity.token(() => api.crumbToken())); // your server signs it
```

## The screens

```dart
runApp(CrumbScope(crumb: crumb, child: const MyApp()));

const CrumbButton()                       // a dot shows when your team answered
CrumbScreens.open(context);               // their requests
CrumbScreens.openForm(context);           // straight to the form
CrumbScreens.openRequest(context, 'FB-12');
```

They use the color you picked in Crumb, and follow dark mode, text size and
the phone's language. To change that, pass `accent: '#5B2EE5'` or
`language: 'fr'`.

The form offers a picture of the screen under it, and sends it only when the
customer adds it. `offerScreenshot: false` turns this off.

Photos and voice notes need plugins. Pass yours, and the buttons appear. With
`image_picker` and `record`:

```dart
final recorder = AudioRecorder();

CrumbScope(
  crumb: crumb,
  pickImages: (max) async => [
    for (final x in (await ImagePicker().pickMultiImage(maxWidth: 2000, imageQuality: 85)).take(max))
      CrumbFile(x.path, mime: x.mimeType ?? 'image/jpeg'),
  ],
  recorder: CrumbRecorder(
    start: () async {
      if (!await recorder.hasPermission()) return false;
      await recorder.start(const RecordConfig(numChannels: 1, bitRate: 48000),
          path: '${(await getTemporaryDirectory()).path}/note.m4a');
      return true;
    },
    stop: () async => CrumbFile((await recorder.stop())!, mime: 'audio/mp4'),
  ),
  child: const MyApp(),
)
```

Crumb turns the recording into a filled-in form, and the customer checks it
and sends. The microphone shows only when your workspace can read recordings.

## Push notifications

With [Firebase set up](../README.md#push-notifications) and `firebase_messaging`:

```dart
final fcm = FirebaseMessaging.instance;
await crumb.registerPush((await fcm.getToken())!);        // after sign-in
fcm.onTokenRefresh.listen(crumb.registerPush);
FirebaseMessaging.onMessageOpenedApp.listen((m) {         // the customer tapped it
  final id = m.data['crumb_request'];
  if (id != null) CrumbScreens.openRequest(context, id);
});
await crumb.unregisterPush((await fcm.getToken())!);      // at sign-out, before identify(null)
```

## Your own screens

```dart
await crumb.submit(FeedbackType.bug, 'Checkout spins forever', files: [CrumbFile(path)]);
await crumb.myRequests();                 // their requests, unread ones marked
await crumb.thread('FB-12');              // the messages; marks them read
await crumb.reply('FB-12', 'Yes, also with half of it.');

// one tap on a screen or feature (shows in Reports, All feedback)
await crumb.react('Checkout', up: false, comment: 'Too many steps');

// a recording (m4a): read it into a form, or send it as it is
await crumb.voiceDraft(CrumbFile(path, mime: 'audio/mp4'));
await crumb.submitVoice(CrumbFile(path, mime: 'audio/mp4'));
```

Tests: `flutter test`.
