# Crumb for React Native

Copy this folder into your app (or add it as a local package), install
`@react-native-async-storage/async-storage` and, if you want sends as soon as
the network is back, `@react-native-community/netinfo`.

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { startCrumb } from "./crumb-react-native/src";

export const crumb = startCrumb({
  baseUrl: "https://your-crumb-host",
  storage: AsyncStorage,
  netInfo: NetInfo,
  appVersion: "4.2.1",
});
crumb.identify({ token: () => api.crumbToken() }); // your server signs it
await crumb.submit({ type: "idea", title: "Let me reorder my last basket" });

// one tap on a screen or feature (lands in Signals)
await crumb.react("Checkout", "down", "Too many steps");

// a voice note your recorder saved (m4a); keep the file until onSent
await crumb.submitVoice({ fileUri: recording.uri });
```

This is plain TypeScript over `fetch`, with no native module.
