/// Crumb feedback for Flutter apps.
///
/// ```dart
/// final crumb = Crumb(
///   baseUrl: 'https://crumb.example.com',
///   storage: CrumbFileStorage(await getApplicationSupportDirectory()), // path_provider
///   context: CrumbDeviceContext.current(appVersion: '4.2.1'),
/// );
/// crumb.identify(CrumbIdentity.token(() => api.crumbToken())); // your backend signs it
///
/// runApp(CrumbScope(crumb: crumb, child: const MyApp()));
///
/// const CrumbButton()                 // anywhere in your app
/// ```
library;

export 'src/core.dart';
export 'src/screens.dart' show CrumbButton, CrumbRecorder, CrumbScope, CrumbScreens;
