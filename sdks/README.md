# Crumb mobile SDKs

MIT licensed. Your app can be closed source.

Native feedback for iOS, Android and React Native apps. Each SDK keeps reports
in an offline queue and sends them when the network is back.

| SDK | Folder | Needs |
| --- | --- | --- |
| iOS (Swift package) | `ios/` | iOS 15+, Swift 5.9+ |
| Android (Kotlin) | `android/` | minSdk 24 |
| React Native | `react-native/` | React Native 0.72+, AsyncStorage |

All three follow the same rules:

1. `submit()` saves the report first, then sends it.
2. Each report has a `client_ref`. Crumb answers a resend of the same ref with
   the first item, so a retry never makes a duplicate.
3. A `2xx` answer ends it. On `401` the SDK asks your app for a fresh token
   once. On `408`, `429`, `5xx` or no network it waits 5 s, doubling up to
   30 minutes. Any other `4xx` drops the report.
4. At most 100 reports wait. A report older than 30 days is dropped.

Besides `submit()`, each SDK has:

- `react(target, up/down, comment?)`: a one-tap thumbs up or down on a
  screen or feature. It lands in Signals as an in-app reaction.
- `submitVoice(file)`: a recorded voice note, filed as a request with the
  audio attached. On Crumb Cloud with AI on, Crumb transcribes it into the
  first message and the title. The audio is uploaded once, and a retry only
  files the request.
5. Each report carries the platform, OS, device model, app version, locale
   and the time it was written. Crumb shows "Written offline, sent 3 hours
   later" on a report that waited.

## Who the customer is

Sign a widget token on your server (the same token as the web widget: HS256
with your workspace signing secret, `iss` = workspace slug, `sub` = customer
email, `account_name`, `exp`). Give the SDK a function that fetches one. The
SDK calls it again when the token expires. See Settings > Install for server
examples.

Self-host only: `identify` by email, without a token. Crumb Cloud refuses it.

`node sdks/pack.mjs` rebuilds the download zips in
`apps/dashboard/public/sdk/`.
