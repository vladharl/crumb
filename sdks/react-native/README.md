# Crumb for React Native

```sh
npm install crumb-react-native @react-native-async-storage/async-storage @react-native-community/netinfo
```

NetInfo is optional: with it, feedback is sent as soon as the network is back.
React Native 0.72+. No native module of its own.

```tsx
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { CrumbButton, CrumbProvider, startCrumb } from "crumb-react-native";

export const crumb = startCrumb({
  baseUrl: "https://your-crumb-host",
  storage: AsyncStorage,
  netInfo: NetInfo,
  appVersion: "4.2.1",
});
crumb.identify({ token: () => api.crumbToken() }); // your server signs it
```

## The screens

```tsx
<CrumbProvider crumb={crumb}>
  <App />
</CrumbProvider>

<CrumbButton />                                          // a dot shows when your team answered
const { open, openForm, openRequest, unread } = useCrumb(); // or your own button
```

They use the color you picked in Crumb, and follow dark mode, text size and
the phone's language. To change that, pass `accent="#5B2EE5"` or
`language="fr"`.

Photos, a picture of the screen and voice notes need native modules. Pass
yours, and the buttons appear. With Expo:

```tsx
import * as ImagePicker from "expo-image-picker";
import { AudioModule, RecordingPresets, useAudioRecorder } from "expo-audio";
import { captureScreen } from "react-native-view-shot";

const audio = useAudioRecorder(RecordingPresets.HIGH_QUALITY);

<CrumbProvider
  crumb={crumb}
  captureScreen={() => captureScreen({ format: "jpg", quality: 0.85 })}
  pickImages={async max => {
    const r = await ImagePicker.launchImageLibraryAsync({ allowsMultipleSelection: true, selectionLimit: max, quality: 0.85 });
    return (r.assets ?? []).map(a => ({ uri: a.uri, mime: a.mimeType }));
  }}
  recorder={{
    start: async () => {
      if (!(await AudioModule.requestRecordingPermissionsAsync()).granted) return false;
      await AudioModule.setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await audio.prepareToRecordAsync();
      audio.record();
    },
    stop: async () => { await audio.stop(); return { uri: audio.uri! }; },
  }}
>
```

Crumb turns the recording into a filled-in form, and the customer checks it
and sends. The microphone shows only when your workspace can read recordings.

## Push notifications

With [Firebase set up](../README.md#push-notifications) and
`@react-native-firebase/messaging`:

```ts
await crumb.registerPush(await messaging().getToken());         // after sign-in
messaging().onTokenRefresh(t => crumb.registerPush(t));
messaging().onNotificationOpenedApp(m => {                      // the customer tapped it
  if (m.data?.crumb_request) openRequest(String(m.data.crumb_request));
});
await crumb.unregisterPush(await messaging().getToken());       // at sign-out, before identify(null)
```

## Your own screens

```ts
await crumb.submit({ type: "idea", title: "Let me reorder my last basket", files: [{ uri: photo.uri }] });
await crumb.myRequests();                      // their requests, unread ones marked
await crumb.thread("FB-12");                   // the messages; marks them read
await crumb.reply("FB-12", "Yes, also with half of it.");

// one tap on a screen or feature (shows in Reports, All feedback)
await crumb.react("Checkout", "down", "Too many steps");

// a recording (m4a): read it into a form, or send it as it is. Keep the file until onSent.
await crumb.voiceDraft({ fileUri: recording.uri });
await crumb.submitVoice({ fileUri: recording.uri });
```
