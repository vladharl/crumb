# Crumb mobile SDKs

MIT licensed. Your app can be closed source.

Native feedback for iOS, Android, React Native and Flutter apps. Each SDK has
ready-made screens (a button, a form, the customer's requests with your
replies), and keeps reports in an offline queue until the network is back.

| SDK | Folder | Needs |
| --- | --- | --- |
| iOS (Swift package) | `ios/` | iOS 15+, Swift 5.9+ |
| Android (Kotlin) | `android/` | minSdk 24 |
| React Native | `react-native/` | React Native 0.72+, AsyncStorage |
| Flutter | `flutter/` | Flutter 3.35+ |

`demo/` has a small app per platform with UI tests, and a stand-in server.

All four follow the same rules:

1. `submit()` saves the report first, then sends it.
2. Each report has a `client_ref`. Crumb answers a resend of the same ref with
   the first item, so a retry never makes a duplicate.
3. A `2xx` answer ends it. On `401` the SDK asks your app for a fresh token
   once. On `408`, `429`, `5xx` or no network it waits 5 s, doubling up to
   30 minutes. Any other `4xx` drops the report.
4. At most 100 reports wait. A report older than 30 days is dropped.
5. Each report carries the platform, OS, device model, app version, locale
   and the time it was written. Crumb shows "Written offline, sent 3 hours
   later" on a report that waited.

Besides `submit()`, each SDK has:

- `files` on a report or a reply: up to 5 pictures, 10 MB each. A picture that
  can't be sent is left out, so the words still arrive.
- `myRequests()`, `thread()` and `reply()`: the customer's requests, your
  team's answers, and theirs. `unreadCount()` counts requests with an answer
  they have not opened on this phone.
- `voiceDraft(file)`: turns a recording into a type, a title and a text for
  the customer to check. Nothing is stored. It can take over a minute.

- `registerPush(token)`, `unregisterPush(token)`: a push notification when your
  team replies. See Push notifications below.
- `react(target, up/down, comment?)`: a one-tap thumbs up or down on a
  screen or feature. It shows in Reports, All feedback.
- `submitVoice(file)`: a recorded voice note, filed as a request with the
  audio attached. On Crumb Cloud with AI on, Crumb transcribes it into the
  first message and the title. The audio is uploaded once, and a retry only
  files the request.

The words in the screens come from the web widget. After a change there, run
`node sdks/strings.mjs`.

## Push notifications

They go through your own Firebase project, for iPhones too.

1. Add Firebase Cloud Messaging to your app. For iOS, upload your APNs key in
   Firebase: Project settings, Cloud Messaging.
2. In Firebase: Project settings, Service accounts, Generate new private key.
   Add that file in Crumb: Settings, Widget, Mobile apps.
3. Give the SDK the phone's Firebase token with `registerPush`.
4. When the customer taps the notification, open the request named in its
   `crumb_request` data.

The notification shows your workspace's name and the request's title, never the
message. It follows the same mute as the reply emails.

## Who the customer is

Sign a widget token on your server (the same token as the web widget: HS256
with your workspace signing secret, `iss` = workspace slug, `sub` = customer
email, `account_name`, `exp`). Give the SDK a function that fetches one. The
SDK calls it again when the token expires. See Settings > Widget > Install for server
examples.

Self-host only: `identify` by email, without a token. Crumb Cloud refuses it.

`node sdks/pack.mjs` rebuilds the download zips in
`apps/dashboard/public/sdk/`.
