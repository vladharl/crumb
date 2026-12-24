import 'dart:convert';
import 'dart:io';

import 'package:crumb_flutter/crumb_flutter.dart';
import 'package:crumb_flutter/src/look.dart';
import 'package:crumb_flutter/src/strings.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake.dart';

void main() {
  late FakeCrumb server;
  late CrumbMemoryStorage storage;
  var clock = DateTime.now();
  Crumb make([CrumbStorage? s]) => Crumb(baseUrl: 'https://c.test/', storage: s ?? storage, client: server.client, now: () => clock);

  setUp(() { server = FakeCrumb(); storage = CrumbMemoryStorage(); clock = DateTime.now(); });

  test('keeps a report while offline and sends it once', () async {
    server.online = false;
    final c = make()..identify(CrumbIdentity.token(() => 'tok'));
    final ref = await c.submit(FeedbackType.bug, '  Checkout spins ', body: 'x');
    await c.flush();
    expect((await c.state(ref)).sent, isFalse);
    expect((await c.waiting()).single.title, 'Checkout spins');
    final saved = (jsonDecode(storage.data['queue']!) as List).single as Map;
    expect(saved['tries'], 1);
    c.close();

    // The app starts again, online.
    server.online = true;
    server.calls.clear();
    final again = make()..identify(CrumbIdentity.token(() => 'tok'));
    await again.flush();
    expect(server.posted('/api/v1/items'), isEmpty, reason: 'not due yet');
    await again.flush(force: true);
    await again.flush(force: true);
    expect(server.posted('/api/v1/items').single, containsPair('client_ref', ref));
    expect(await again.pending(), 0);
    expect((await again.state(ref)).sent, isTrue);
  });

  test('asks for a fresh token once', () async {
    var n = 0;
    final c = make()..identify(CrumbIdentity.token(() => 'tok${++n}'));
    server.expired = 1;
    expect(await c.myRequests(), hasLength(2));
    expect(n, 2);
  });

  test('says why Crumb refused a report', () async {
    final c = make()..identify(CrumbIdentity.token(() => 'tok'));
    final ref = await c.submit(FeedbackType.bug, 'blocked');
    await c.flush();
    expect((await c.state(ref)).code, 'submitter_blocked');
    expect(await c.pending(), 0);
  });

  test('keeps its own copy of pictures, sends them, then removes it', () async {
    final dir = await Directory.systemTemp.createTemp('crumb');
    addTearDown(() => dir.delete(recursive: true));
    final pic = await File('${dir.path}/a.jpg').writeAsBytes([1, 2, 3]);
    server.online = false;
    final files = CrumbFileStorage(dir);
    final c = make(files)..identify(CrumbIdentity.token(() => 'tok'));
    await c.submit(FeedbackType.bug, 'With a picture', files: [CrumbFile(pic.path), const CrumbFile('/nowhere.jpg')]);
    await c.flush();
    await pic.delete();
    expect(files.files.listSync(), hasLength(1));
    c.close();
    server.online = true;
    final again = make(files)..identify(CrumbIdentity.token(() => 'tok'));
    await again.flush(force: true);
    expect(server.posted('/api/v1/items').last['attachment_ids'], hasLength(1));
    final up = server.calls.firstWhere((r) => r.url.path == '/api/v1/uploads' && r.bodyBytes.isNotEmpty);
    expect(up.headers['content-type'], startsWith('multipart/form-data; boundary='));
    expect(latin1.decode(up.bodyBytes), contains('Content-Type: image/jpeg'));
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(files.files.listSync(), isEmpty);
  });

  test('never sends one person’s report as the next person', () async {
    server.online = false;
    final c = make()..identify(CrumbIdentity.token(() => 'a', user: 'ana'));
    await c.submit(FeedbackType.bug, 'Ana wrote this');
    await c.flush();
    server.online = true;
    server.calls.clear();
    c.identify(CrumbIdentity.token(() => 'b', user: 'ben'));
    await c.flush(force: true);
    expect(server.posted('/api/v1/items'), isEmpty);
    expect(await c.waiting(), isEmpty);
    c.identify(CrumbIdentity.token(() => 'a', user: 'ana'));
    await c.flush(force: true);
    expect(server.posted('/api/v1/items'), hasLength(1));
  });

  test('marks a reply as read when it is opened', () async {
    final c = make()..identify(CrumbIdentity.token(() => 'tok'));
    expect(await c.unreadCount(), 1);
    final t = await c.thread('FB-12');
    expect(t.messages.last.fromTeam, isTrue);
    expect(await c.unreadCount(), 0);
    clock = clock.add(const Duration(days: 20));
    expect(await make(CrumbMemoryStorage()..data.addAll({})).unreadCount().catchError((_) => -1), -1, reason: 'nobody signed in');
  });

  test('a voice note without words has no type', () async {
    final c = make()..identify(CrumbIdentity.token(() => 'tok'));
    final f = await File('${Directory.systemTemp.path}/crumb-note.m4a').writeAsBytes([1]);
    await c.submitVoice(CrumbFile(f.path));
    await c.flush();
    final sent = server.posted('/api/v1/items').single;
    expect(sent['voice'], true);
    expect(sent.containsKey('type'), isFalse);
    expect(sent['title'], 'Voice note');
  });

  test('registers the phone for push, and forgets it', () async {
    final server = FakeCrumb()..expired = 1;
    final c = Crumb(baseUrl: 'https://c.test', storage: CrumbMemoryStorage(), client: server.client,
        context: const CrumbDeviceContext(platform: 'android', locale: 'fr-CA'));
    c.identify(CrumbIdentity.token(() async => 'tok'));
    await c.registerPush('fcm-1');
    expect(jsonDecode(server.calls.last.body), {'token': 'fcm-1', 'platform': 'android', 'locale': 'fr-CA'});
    await c.unregisterPush('fcm-1');
    expect(server.calls.last.method, 'DELETE');
    expect(jsonDecode(server.calls.last.body), {'token': 'fcm-1'});
  });

  test('buttons are readable in any color', () {
    for (final accent in [null, '#2F5BFF', '#fff', '#000', '#FFD400', '#5B2EE5', 'nope']) {
      for (final dark in [false, true]) {
        final l = Look.of(accent, dark: dark);
        expect(Look.contrast(l.fill, l.onFill), greaterThanOrEqualTo(4.4), reason: '$accent $dark');
        expect(Look.contrast(l.fill, l.ground), greaterThanOrEqualTo(1.25));
      }
    }
  });

  test('has every word in every language', () {
    for (final t in crumbStrings.entries) { expect(t.value.keys, crumbStrings['en']!.keys, reason: t.key); }
    expect(Words('de-AT').tag, 'de');
    expect(Words('fr_CA').tag, 'fr-CA');
    expect(Words('xx').tag, 'en');
  });
}
