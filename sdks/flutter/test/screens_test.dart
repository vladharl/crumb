import 'dart:io';

import 'package:crumb_flutter/crumb_flutter.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake.dart';

// CRUMB_SHOTS=/some/folder also writes a picture of each step.
final shots = Platform.environment['CRUMB_SHOTS'];

void main() {
  late FakeCrumb server;
  late Crumb crumb;

  setUpAll(() async {
    if (shots == null) return;
    final fonts = '${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts';
    for (final (family, files) in [('Roboto', ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf']), ('MaterialIcons', ['MaterialIcons-Regular.otf'])]) {
      final l = FontLoader(family);
      for (final f in files) { l.addFont(File('$fonts/$f').readAsBytes().then((b) => ByteData.view(b.buffer))); }
      await l.load();
    }
  });

  Future<void> shot(WidgetTester t, String name) async {
    if (shots != null) await expectLater(find.byType(WidgetsApp), matchesGoldenFile('$shots/$name.png'));
  }

  // Real files and the queue need real time, the animations need pumps.
  Future<void> settle(WidgetTester t) async {
    for (var i = 0; i < 12; i++) {
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 15)));
      await t.pump(const Duration(milliseconds: 60));
    }
  }

  Future<void> start(WidgetTester t, {bool dark = false, double scale = 1, Future<List<CrumbFile>> Function(int)? pick, CrumbRecorder? recorder}) async {
    t.view.physicalSize = const Size(390 * 2, 780 * 2);
    t.view.devicePixelRatio = 2;
    t.platformDispatcher.platformBrightnessTestValue = dark ? Brightness.dark : Brightness.light;
    t.platformDispatcher.textScaleFactorTestValue = scale;
    addTearDown(t.view.reset);
    addTearDown(t.platformDispatcher.clearAllTestValues);
    crumb = Crumb(baseUrl: 'https://c.test', storage: CrumbMemoryStorage(), client: server.client)..identify(CrumbIdentity.token(() => 'tok'));
    await t.pumpWidget(CrumbScope(
      crumb: crumb, language: 'en', pickImages: pick, recorder: recorder,
      child: MaterialApp(debugShowCheckedModeBanner: false, home: const Scaffold(body: Align(alignment: Alignment(0.9, 0.9), child: CrumbButton()))),
    ));
    await settle(t);
  }

  Future<void> tap(WidgetTester t, Finder f) async { await t.tap(f); await settle(t); }
  Future<void> end(WidgetTester t) async { await t.pumpWidget(const SizedBox()); crumb.close(); await t.pump(const Duration(seconds: 200)); }

  setUp(() => server = FakeCrumb());

  testWidgets('read and answer', (t) async {
    final handle = t.ensureSemantics();
    await start(t);
    expect(find.bySemanticsLabel('Feedback, New reply'), findsOneWidget);
    await tap(t, find.text('Feedback'));
    await shot(t, '1-home');
    await tap(t, find.textContaining('The order screen'));
    expect(find.textContaining('Does it also happen'), findsOneWidget);
    await t.enterText(find.byType(TextField), 'Yes, also with half of it.');
    await settle(t);
    await shot(t, '2-conversation');
    await tap(t, find.bySemanticsLabel('Send'));
    expect(find.widgetWithText(SelectableText, 'Yes, also with half of it.'), findsOneWidget);
    expect(t.widget<TextField>(find.byType(TextField)).controller!.text, isEmpty);
    await tap(t, find.bySemanticsLabel('Back'));
    expect(find.text('New reply'), findsNothing);
    await tap(t, find.bySemanticsLabel('Close'));
    expect(find.text('Share feedback'), findsNothing);
    await end(t);
    handle.dispose();
  });

  testWidgets('a report with a picture of the screen', (t) async {
    final handle = t.ensureSemantics();
    await start(t, pick: (_) async => []);
    await tap(t, find.text('Feedback'));
    await tap(t, find.text('Share feedback'));
    await tap(t, find.text('Send'));
    expect(find.text('Add a one-line title.'), findsOneWidget);
    await tap(t, find.bySemanticsLabel('Type: Idea'));
    await shot(t, '3-type-menu');
    await tap(t, find.text('Bug'));
    await t.enterText(find.byType(TextField).first, 'Totals are cut off');
    await settle(t);
    expect(find.text('Add a one-line title.'), findsNothing);
    await tap(t, find.bySemanticsLabel('Add photo'));
    await tap(t, find.text('This screen'));
    await shot(t, '4-form');
    expect(find.bySemanticsLabel('Remove: Photos 1'), findsOneWidget);
    await tap(t, find.text('Send'));
    expect(find.text('Feedback sent'), findsOneWidget);
    expect(find.text('Totals are cut off'), findsOneWidget);
    await shot(t, '5-sent');
    final sent = server.posted('/api/v1/items').single;
    expect(sent['type'], 'bug');
    expect(sent['attachment_ids'], hasLength(1));
    await end(t);
    handle.dispose();
  });

  CrumbRecorder recorder({bool allowed = true}) => CrumbRecorder(
    start: () async => allowed,
    stop: () async => CrumbFile((File('${Directory.systemTemp.path}/crumb-take.m4a')..writeAsBytesSync([1])).path, mime: 'audio/mp4'),
  );

  Future<void> record(WidgetTester t) async {
    await tap(t, find.text('Feedback'));
    await tap(t, find.text('Share feedback'));
    await tap(t, find.bySemanticsLabel('Voice note'));
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 750)));
    await t.pump(const Duration(milliseconds: 300));
  }

  testWidgets('a voice note fills in the form', (t) async {
    final handle = t.ensureSemantics();
    await start(t, dark: true, recorder: recorder());
    await record(t);
    await shot(t, '6-recording');
    await t.tap(find.text('Stop'));
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
    await t.pump();
    expect(find.textContaining('Turning your recording'), findsOneWidget);
    await t.pump(const Duration(seconds: 1));
    await settle(t);
    expect(find.text('Tips are missing from the daily report'), findsOneWidget);
    expect(find.bySemanticsLabel('Type: Bug'), findsOneWidget);
    await shot(t, '7-filled-in');
    await tap(t, find.text('Send'));
    final sent = server.posted('/api/v1/items').single;
    expect(sent, containsPair('voice', true));
    expect(sent, containsPair('type', 'bug'));
    await end(t);
    handle.dispose();
  });

  testWidgets('a voice note Crumb could not read goes as it is', (t) async {
    final handle = t.ensureSemantics();
    server.draftStatus = 502;
    await start(t, recorder: recorder());
    await record(t);
    await t.tap(find.text('Stop'));
    await settle(t);
    await t.pump(const Duration(seconds: 1));
    await settle(t);
    expect(find.textContaining('Your recording is attached'), findsOneWidget);
    await tap(t, find.text('Send'));
    expect(server.posted('/api/v1/items').single.containsKey('type'), isFalse);
    await end(t);
    handle.dispose();
  });

  testWidgets('no microphone button when the workspace cannot read recordings', (t) async {
    final handle = t.ensureSemantics();
    server.voice = false;
    await start(t, recorder: recorder());
    await tap(t, find.text('Feedback'));
    await tap(t, find.text('Share feedback'));
    expect(find.bySemanticsLabel('Voice note'), findsNothing);
    await end(t);
    handle.dispose();
  });

  testWidgets('offline, then online', (t) async {
    await start(t);
    server.online = false;
    await tap(t, find.text('Feedback'));
    await tap(t, find.text('Share feedback'));
    await t.enterText(find.byType(TextField).first, 'Written in the tunnel');
    await tap(t, find.text('Send'));
    expect(find.text('Waiting to send'), findsOneWidget);
    expect(find.textContaining('Saved.'), findsOneWidget);
    await shot(t, '8-offline');
    server.online = true;
    await t.runAsync(() => crumb.flush(force: true));
    await settle(t);
    expect(find.text('Waiting to send'), findsNothing);
    expect(find.text('Written in the tunnel'), findsOneWidget);
    await end(t);
  });

  testWidgets('nothing overflows with large text on a dark phone', (t) async {
    await start(t, dark: true, scale: 2, recorder: recorder(), pick: (_) async => []);
    await tap(t, find.text('Feedback'));
    await shot(t, '9-large');
    await tap(t, find.textContaining('The order screen'));
    await shot(t, '10-large');
    await end(t);
  });
}
