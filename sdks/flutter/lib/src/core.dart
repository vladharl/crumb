// Crumb mobile SDK core: an offline queue in front of the public items API.
// No Flutter widgets here. The iOS, Android and React Native SDKs follow the
// same rules:
//   - submit() saves first, then sends. Nothing is lost when the app is offline.
//   - Every queued report carries a client_ref. Crumb answers a resend of the
//     same ref with the first item, so a retry never makes a duplicate.
//   - 2xx: done. 401: ask the app for a fresh token once, then wait.
//     408, 429, 5xx and network errors: wait (5 s doubling, at most 30 min).
//     Any other 4xx: the report can never be accepted, so drop it.
//   - At most 100 reports wait; the oldest goes first. A report older than
//     30 days is dropped.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

enum FeedbackType { bug, idea, question }

/// Where the queue lives between runs of the app.
abstract class CrumbStorage {
  Future<String?> read(String key);
  Future<void> write(String key, String value);

  /// A folder for copies of pictures and recordings that wait to be sent.
  /// Null: they are read from where the app left them.
  Directory? get files => null;
}

/// Keeps the queue in files in [dir]. Give it the app's support folder.
class CrumbFileStorage implements CrumbStorage {
  CrumbFileStorage(Directory dir) : dir = Directory('${dir.path}/crumb');
  final Directory dir;

  @override
  Directory get files => Directory('${dir.path}/files');

  @override
  Future<String?> read(String key) async {
    final f = File('${dir.path}/$key.json');
    return await f.exists() ? f.readAsString() : null;
  }

  // Written next to the real file, then moved over it: a crash halfway leaves the old one.
  @override
  Future<void> write(String key, String value) async {
    await dir.create(recursive: true);
    final next = File('${dir.path}/$key.tmp');
    await next.writeAsString(value, flush: true);
    await next.rename('${dir.path}/$key.json');
  }
}

/// Keeps everything in memory: for tests.
class CrumbMemoryStorage implements CrumbStorage {
  final data = <String, String>{};
  @override
  Directory? get files => null;
  @override
  Future<String?> read(String key) async => data[key];
  @override
  Future<void> write(String key, String value) async => data[key] = value;
}

/// Who the customer is.
class CrumbIdentity {
  /// Recommended: your backend signs a widget token (HS256, workspace secret).
  /// Called again when Crumb says the token expired. [user] is your own id for
  /// the person: on a phone that people share, it keeps a report written
  /// offline with whoever wrote it.
  const CrumbIdentity.token(FutureOr<String> Function() this.token, {this.user}) : email = null, name = null, company = null;

  /// Self-host only (Crumb Cloud refuses it): trust the app for the email.
  const CrumbIdentity.email(String this.email, {this.name, this.company}) : token = null, user = email;

  final FutureOr<String> Function()? token;
  final String? user, email, name, company;
}

class CrumbDeviceContext {
  const CrumbDeviceContext({this.platform, this.os, this.device, this.appVersion, this.channel, this.locale});

  /// What Dart knows by itself. Pass [os] and [device] from device_info_plus for more.
  factory CrumbDeviceContext.current({String? os, String? device, String? appVersion, String? channel}) {
    final v = RegExp(r'\d+(\.\d+)*').firstMatch(Platform.operatingSystemVersion)?.group(0);
    return CrumbDeviceContext(
      platform: Platform.isIOS ? 'ios' : Platform.isAndroid ? 'android' : null,
      os: os ?? (Platform.isIOS && v != null ? 'iOS $v' : null),
      device: device, appVersion: appVersion, channel: channel,
      locale: Platform.localeName.replaceAll('_', '-'),
    );
  }

  final String? platform, os, device, appVersion, channel, locale;
}

/// A picture to send, or an answer's attachment.
class CrumbFile {
  const CrumbFile(this.path, {this.mime = 'image/jpeg', this.name});
  final String path, mime;
  final String? name;
}

class MyRequest {
  const MyRequest({
    required this.shortId, required this.title, required this.status, this.turn, required this.updatedAt,
    this.type, this.merged = false, this.lastTeamReplyAt, this.unread = false,
  });
  final String shortId, title, status, updatedAt;
  final String? turn, lastTeamReplyAt;
  final FeedbackType? type;
  final bool merged;

  /// Your team answered since the customer last opened it on this phone.
  final bool unread;
}

class ThreadFile {
  const ThreadFile({required this.id, required this.name, required this.mime, required this.size, required this.url});
  final String id, name, mime, url;
  final int size;
}

class ThreadMessage {
  const ThreadMessage({required this.id, required this.fromTeam, required this.author, required this.body, required this.createdAt, this.files = const []});
  final String id, author, body, createdAt;
  final bool fromTeam;
  final List<ThreadFile> files;
}

class FeedbackThread {
  const FeedbackThread({required this.shortId, required this.title, this.type, required this.status, this.statusReason, this.merged = false, this.team = '', this.messages = const []});
  final String shortId, title, status, team;
  final String? statusReason;
  final FeedbackType? type;
  final bool merged;
  final List<ThreadMessage> messages;
}

/// Your workspace. [voice]: it turns recordings into text ([Crumb.voiceDraft]).
class CrumbProfile {
  const CrumbProfile({this.team = '', this.accent, this.voice = false});
  final String team;
  final String? accent;
  final bool voice;
}

/// What Crumb heard in a recording, for the customer to check. [type] is null when it couldn't tell.
class VoiceDraft {
  const VoiceDraft(this.type, this.title, this.body);
  final FeedbackType? type;
  final String title, body;
}

class WaitingReport {
  const WaitingReport(this.ref, this.title);
  final String ref, title;
}

/// What became of a report. [code]: why Crumb refused it.
class SubmitState {
  const SubmitState._(this.sent, this.code);
  static const waiting = SubmitState._(false, null);
  static const done = SubmitState._(true, null);
  final bool sent;
  final String? code;
}

/// [code] is Crumb's error code ("submitter_blocked"), or "offline", or "http_500".
class CrumbException implements Exception {
  const CrumbException(this.code, [this.status = 0]);
  final String code;
  final int status;
  @override
  String toString() => 'CrumbException: $code';
}

enum _Outcome { sent, retry, drop, auth, skip }

class _Upload {
  _Upload.ok(String this.id) : outcome = _Outcome.sent, error = '';
  _Upload.no(this.outcome, this.error) : id = null;
  final String? id;
  final _Outcome outcome;
  final String error;
}

class _Queued {
  _Queued(this.json);
  final Map<String, dynamic> json;
  String get ref => json['ref'] as String;
  String get kind => json['kind'] as String? ?? 'report';
  String get title => json['title'] as String;
  String? get owner => json['owner'] as String?;
  int get tries => json['tries'] as int? ?? 0;
  int get nextAt => json['nextAt'] as int? ?? 0;
  DateTime? get writtenAt => DateTime.tryParse(json['writtenAt'] as String? ?? '');
  // The recording first (for a voice note), then the pictures: {path, mime, name, id?}
  List<Map<String, dynamic>> get files => ((json['files'] as List?) ?? const []).cast<Map<String, dynamic>>();
}

class Crumb {
  Crumb({
    required String baseUrl, required this.storage, this.workspace, this.context = const CrumbDeviceContext(),
    http.Client? client, DateTime Function()? now, this.onSent, this.onDropped,
  })  : _base = baseUrl.replaceAll(RegExp(r'/+$'), ''), _http = client ?? http.Client(), _now = now ?? DateTime.now;

  static const maxFiles = 5, maxQueue = 100;
  static const maxAge = Duration(days: 30), maxVoice = Duration(minutes: 2);
  static const _news = Duration(days: 14);

  final String _base;
  final http.Client _http;
  final DateTime Function() _now;
  final CrumbStorage storage;

  /// Your workspace's slug. Needed for email identity only.
  final String? workspace;
  CrumbDeviceContext context;
  void Function(String ref, String shortId)? onSent;
  void Function(String ref, String error)? onDropped;

  CrumbIdentity? _identity;
  String? _token, _owner;
  Future<List<_Queued>>? _loading;
  List<_Queued> _queue = [];
  final _refused = <String, String>{}; // this run of the app
  final _changes = StreamController<void>.broadcast();
  Future<void> _last = Future.value();
  Future<void> _saves = Future.value();
  Timer? _timer;

  /// Fires when the queue, the identity or a read mark changes.
  Stream<void> get changes => _changes.stream;

  void identify(CrumbIdentity? who) {
    _identity = who;
    _token = null;
    _owner = who?.user;
    _changes.add(null);
    if (who != null) unawaited(flush());
  }

  /// Saves the report, then tries to send everything waiting. Completes with the
  /// report's ref once it is saved, whether or not the network is up.
  Future<String> submit(FeedbackType type, String title, {String? body, List<CrumbFile> files = const []}) {
    final t = title.trim();
    if (t.isEmpty) throw ArgumentError.value(title, 'title', 'is empty');
    return _enqueue({'kind': 'report', 'type': type.name, 'title': _cut(t, 300), 'body': _cut(body, 20000)}, files);
  }

  /// One tap: a thumbs up or down on a screen or feature, with an optional few words.
  Future<String> react(String target, {required bool up, String? comment}) {
    final t = _cut(target.trim(), 80)!;
    if (t.isEmpty) throw ArgumentError.value(target, 'target', 'is empty');
    return _enqueue({'kind': 'reaction', 'title': t, 'target': t, 'reaction': up ? 'up' : 'down', 'body': _cut(_words(comment), 2000)}, const []);
  }

  /// A recorded voice note (m4a, aac, mp3, ogg, webm or wav), filed as a request.
  /// Leave [type] out and Crumb reads it from the recording.
  Future<String> submitVoice(CrumbFile recording, {FeedbackType? type, String? title, String? body, List<CrumbFile> files = const []}) =>
      _enqueue({
        'kind': 'voice', 'type': type?.name, 'title': _cut(_words(title) ?? 'Voice note', 300), 'body': _cut(_words(body), 20000),
      }, [recording, ...files]);

  static String? _words(String? s) => s == null || s.trim().isEmpty ? null : s.trim();
  // By code point, so an emoji is never cut in half.
  static String? _cut(String? s, int max) => s == null || s.length <= max ? s : String.fromCharCodes(s.runes.take(max));

  static String _newRef() {
    final r = Random.secure();
    return List.generate(32, (_) => r.nextInt(16).toRadixString(16)).join();
  }

  Future<String> _enqueue(Map<String, dynamic> fields, List<CrumbFile> files) async {
    await _load();
    final ref = _newRef();
    final voice = fields['kind'] == 'voice';
    final kept = <Map<String, dynamic>>[];
    for (final (i, f) in files.take(maxFiles + (voice ? 1 : 0)).indexed) {
      final isVoice = voice && i == 0;
      var path = f.path;
      final dir = storage.files;
      if (dir != null) {
        try {
          await dir.create(recursive: true);
          path = (await File(f.path).copy('${dir.path}/$ref-$i')).path;
        } on FileSystemException {
          // A picture that can't be read is left out: the words matter more.
          if (isVoice) throw const CrumbException('file_unreadable');
          continue;
        }
      }
      // Only the name: iOS moves the app's folder on an update.
      kept.add({'path': dir == null ? path : '$ref-$i', 'mime': isVoice ? _audio(f.mime) : f.mime, 'name': f.name ?? _name(isVoice ? _audio(f.mime) : f.mime, isVoice)});
    }
    _queue.add(_Queued({
      ...fields, 'ref': ref, 'writtenAt': _now().toUtc().toIso8601String(), 'tries': 0, 'nextAt': 0, 'owner': _owner,
      if (kept.isNotEmpty) 'files': kept,
    }));
    while (_queue.length > maxQueue) {
      _drop(_queue.first, 'queue_full');
    }
    await _save();
    unawaited(flush());
    return ref;
  }

  static String _audio(String mime) => mime.startsWith('audio/') ? mime : 'audio/mp4';

  static String _name(String mime, bool voice) {
    if (mime == 'image/png') return 'screenshot.png';
    if (!voice) return 'screenshot.jpg';
    final e = mime.split('/').last.replaceFirst('x-', '');
    return 'voice-note.${switch (e) { 'mp4' => 'm4a', 'mpeg' => 'mp3', _ => e }}';
  }

  File _file(String path) => path.contains('/') || storage.files == null ? File(path) : File('${storage.files!.path}/$path');

  /// How many reports wait on this phone.
  Future<int> pending() async => (await _load()).length;

  /// Requests still on this phone, newest first.
  Future<List<WaitingReport>> waiting() async =>
      [for (final i in (await _load()).reversed) if (i.kind != 'reaction' && _mine(i)) WaitingReport(i.ref, i.title)];

  /// Still waiting, sent, or refused. Ask after [flush] to know how a [submit] went.
  Future<SubmitState> state(String ref) async {
    final code = _refused[ref];
    if (code != null) return SubmitState._(false, code);
    return (await _load()).any((i) => i.ref == ref) ? SubmitState.waiting : SubmitState.done;
  }

  bool _mine(_Queued i) => i.owner == null || _owner == null || i.owner == _owner;

  /// Sends what is due. Safe to call often. [force]: now, even if a wait is running
  /// (the network came back). Calls run one after another, never two at once.
  Future<int> flush({bool force = false}) {
    final run = _last.then((_) => _flush(force));
    _last = run.then((_) {}, onError: (_) {});
    return run;
  }

  Future<int> _flush(bool force) async {
    await _load();
    for (final item in [..._queue]) {
      if (!_queue.contains(item)) continue;
      final now = _now();
      if (now.difference(item.writtenAt ?? now) > maxAge) { _drop(item, 'too_old'); continue; }
      if (!force && item.nextAt > now.millisecondsSinceEpoch) continue;
      if (_identity == null) break;
      if (!_mine(item)) continue; // someone else's, until they sign in again
      var out = await _send(item);
      if (out == _Outcome.auth && _identity?.token != null) {
        _token = null;
        out = await _send(item);
      }
      if (out != _Outcome.retry && out != _Outcome.auth) continue;
      // Wait, and stop this round: the network or the token is the problem, not this one report.
      item.json['tries'] = item.tries + 1;
      item.json['nextAt'] = _now().add(backoff(item.tries)).millisecondsSinceEpoch;
      break;
    }
    await _save();
    _schedule();
    return _queue.length;
  }

  static Duration backoff(int tries) => Duration(seconds: min(5 * pow(2, min(max(0, tries - 1), 20)).toInt(), 1800));

  // One timer, for the next report that is due.
  void _schedule() {
    _timer?.cancel();
    final due = [for (final i in _queue) if (i.nextAt > 0 && _mine(i)) i.nextAt];
    if (due.isEmpty) return;
    final ms = due.reduce(min) - _now().millisecondsSinceEpoch;
    _timer = Timer(Duration(milliseconds: max(1000, ms)), () => unawaited(flush()));
  }

  /// Stops the timer. The queue stays on the phone.
  void close() {
    _timer?.cancel();
    _changes.close();
  }

  Future<_Outcome> _send(_Queued item) async {
    final Map<String, String> headers, who;
    try { (headers, who) = await _auth(); } catch (_) { return _Outcome.auth; }
    if (!_mine(item)) return _Outcome.skip; // the token just told us who this is
    final voice = item.kind == 'voice';
    final ids = <String>[];
    for (final f in [...item.files]) {
      if (f['id'] == null) {
        final up = await _upload(_file(f['path'] as String), f['mime'] as String, f['name'] as String, headers, who);
        if (up.id == null) {
          if (up.outcome != _Outcome.drop) return up.outcome;
          if (voice && identical(f, item.files.first)) return _drop(item, up.error);
          // A picture that is gone or refused must not cost the customer their words.
          item.files.remove(f);
          _delete(f);
          continue;
        }
        f['id'] = up.id;
        await _save();
      }
      ids.add(f['id'] as String);
    }
    final c = context;
    final ctx = _clean({
      'platform': c.platform, 'os': c.os, 'device': c.device, 'app_version': c.appVersion, 'channel': c.channel, 'locale': c.locale,
      'written_at': item.json['writtenAt'],
    });
    final j = item.json;
    final http.Response res;
    try {
      res = await _http.post(
        Uri.parse(item.kind == 'reaction' ? '$_base/api/v1/reactions' : '$_base/api/v1/items'),
        headers: {...headers, 'Content-Type': 'application/json'},
        body: jsonEncode(_clean(item.kind == 'reaction'
            ? {...who, 'target': j['target'], 'reaction': j['reaction'], 'comment': j['body'], 'client_ref': item.ref, 'context': ctx}
            : {
                ...who, 'type': j['type'], 'title': item.title, 'body': j['body'], 'client_ref': item.ref, 'context': ctx,
                if (voice) 'voice': true, if (ids.isNotEmpty) 'attachment_ids': ids,
              })),
      ).timeout(const Duration(seconds: 30));
    } catch (_) { return _Outcome.retry; }
    final body = _json(res);
    if (res.statusCode ~/ 100 == 2) {
      _remove(item);
      onSent?.call(item.ref, body['short_id'] as String? ?? '');
      return _Outcome.sent;
    }
    if (res.statusCode == 401) return _Outcome.auth;
    if (_later(res.statusCode)) return _Outcome.retry;
    // An older self-hosted Crumb wants a type on a voice note too.
    if (voice && j['type'] == null && res.statusCode == 400) {
      j['type'] = 'idea';
      return _send(item);
    }
    return _drop(item, body['error'] as String? ?? 'http_${res.statusCode}');
  }

  static bool _later(int s) => s == 408 || s == 429 || s >= 500;
  static Map<String, dynamic> _clean(Map<String, dynamic> m) => {for (final e in m.entries) if (e.value != null) e.key: e.value};
  static Map<String, dynamic> _json(http.Response r) {
    try {
      final j = jsonDecode(utf8.decode(r.bodyBytes));
      return j is Map<String, dynamic> ? j : {};
    } on FormatException { return {}; }
  }

  _Outcome _drop(_Queued item, String error) {
    _refused[item.ref] = error;
    _remove(item);
    onDropped?.call(item.ref, error);
    return _Outcome.drop;
  }

  void _remove(_Queued item) {
    _queue.remove(item);
    item.files.forEach(_delete);
  }

  // Only our own copies, never the app's files.
  void _delete(Map<String, dynamic> f) {
    final path = f['path'] as String;
    if (storage.files != null && !path.contains('/')) _file(path).delete().then((_) {}, onError: (_) {});
  }

  // One file. Its id is saved on the queued item, so a retry does not upload it again.
  Future<_Upload> _upload(File file, String mime, String name, Map<String, String> headers, Map<String, String> who) async {
    final http.Response res;
    try {
      res = await _multipart('uploads', file, mime, name, headers, who, const Duration(seconds: 90));
    } on FileSystemException {
      return _Upload.no(_Outcome.drop, 'file_unreadable');
    } catch (_) {
      return _Upload.no(_Outcome.retry, 'offline');
    }
    final j = _json(res);
    if (res.statusCode ~/ 100 == 2) return j['id'] is String ? _Upload.ok(j['id'] as String) : _Upload.no(_Outcome.retry, 'no_id');
    if (res.statusCode == 401) return _Upload.no(_Outcome.auth, 'unauthorized');
    if (_later(res.statusCode)) return _Upload.no(_Outcome.retry, 'http_${res.statusCode}');
    return _Upload.no(_Outcome.drop, j['error'] as String? ?? 'http_${res.statusCode}');
  }

  // Built by hand: http's MultipartFile needs another package to set the file's type.
  Future<http.Response> _multipart(String path, File file, String mime, String name, Map<String, String> headers, Map<String, String> who, Duration limit) async {
    final bytes = await file.readAsBytes();
    final mark = 'crumb-${_newRef()}';
    final b = BytesBuilder();
    void line(String s) => b.add(utf8.encode('$s\r\n'));
    who.forEach((k, v) { line('--$mark'); line('Content-Disposition: form-data; name="$k"'); line(''); line(v); });
    line('--$mark');
    line('Content-Disposition: form-data; name="file"; filename="${name.replaceAll(RegExp(r'["\r\n]'), '_')}"');
    line('Content-Type: $mime');
    line('');
    b.add(bytes);
    line('');
    line('--$mark--');
    return _http.post(Uri.parse('$_base/api/v1/$path'),
        headers: {...headers, 'Content-Type': 'multipart/form-data; boundary=$mark'}, body: b.takeBytes()).timeout(limit);
  }

  Future<(Map<String, String>, Map<String, String>)> _auth() async {
    final id = _identity;
    if (id == null) throw const CrumbException('not_identified');
    if (id.token != null) {
      if (_token == null) {
        final String t;
        try { t = await id.token!(); } catch (_) { throw const CrumbException('token_unavailable'); }
        if (_identity != id) throw const CrumbException('token_unavailable');
        _token = t;
        _owner ??= tokenSubject(t);
      }
      return ({'Authorization': 'Bearer $_token'}, <String, String>{});
    }
    return (<String, String>{}, {
      'account_user_email': id.email!,
      if (workspace != null) 'workspace_slug': workspace!,
      if (id.name != null) 'account_user_name': id.name!,
      if (id.company != null) 'account_name': id.company!,
    });
  }

  /// The `sub` of a widget token, read without checking it (Crumb checks it).
  static String? tokenSubject(String jwt) {
    try {
      final j = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(jwt.split('.')[1]))));
      final sub = (j as Map)['sub'];
      return sub is String ? sub : null;
    } catch (_) { return null; }
  }

  // One call as the customer: a fresh token once on 401, a CrumbException otherwise.
  Future<Map<String, dynamic>> _ask(Future<http.Response> Function(Map<String, String> headers, Map<String, String> who) call) async {
    for (var again = false;; again = true) {
      final (headers, who) = await _auth();
      final http.Response res;
      try { res = await call(headers, who); }
      on FileSystemException { throw const CrumbException('file_unreadable'); }
      catch (_) { throw const CrumbException('offline'); }
      if (res.statusCode == 401 && !again && _identity?.token != null) { _token = null; continue; }
      final j = _json(res);
      if (res.statusCode ~/ 100 != 2) throw CrumbException(j['error'] as String? ?? 'http_${res.statusCode}', res.statusCode);
      return j;
    }
  }

  Future<Map<String, dynamic>> _get(String path) => _ask((headers, who) => _http.get(Uri.parse('$_base/api/v1/$path').replace(queryParameters: who.isEmpty ? null : {
        if (who['workspace_slug'] != null) 'workspace': who['workspace_slug'], 'email': who['account_user_email'],
      }), headers: headers).timeout(const Duration(seconds: 30)));

  /// Your workspace's name and color, for the ready-made screens.
  Future<CrumbProfile> profile() async {
    final ws = (await _get('me'))['workspace'] as Map<String, dynamic>? ?? {};
    await storage.write('profile', jsonEncode(ws));
    return _profile(ws);
  }

  /// The profile from last time, so the screens don't change color as they open.
  Future<CrumbProfile?> lastProfile() async {
    try { return _profile(jsonDecode((await storage.read('profile'))!) as Map<String, dynamic>); } catch (_) { return null; }
  }

  static CrumbProfile _profile(Map<String, dynamic> ws) =>
      CrumbProfile(team: ws['name'] as String? ?? '', accent: ws['accent'] as String?, voice: ws['voice'] == true);

  /// The customer's own requests, newest first.
  Future<List<MyRequest>> myRequests() async {
    final list = (await _get('items'))['items'] as List? ?? const [];
    final seen = await _seen();
    // A reply from long before the customer first opened it here is not news.
    final news = _now().subtract(_news).toUtc().toIso8601String();
    return [
      for (final i in list.cast<Map<String, dynamic>>())
        MyRequest(
          shortId: i['short_id'] as String, title: i['title'] as String, status: i['status'] as String, turn: i['turn'] as String?,
          updatedAt: i['updated_at'] as String, type: FeedbackType.values.asNameMap()[i['type']], merged: i['merged'] == true,
          lastTeamReplyAt: i['last_vendor_reply_at'] as String?,
          unread: ((i['last_vendor_reply_at'] as String?) ?? '').compareTo(seen[i['short_id']] ?? news) > 0,
        ),
    ];
  }

  /// Requests your team answered since the customer last opened them here.
  Future<int> unreadCount() async => (await myRequests()).where((r) => r.unread).length;

  /// One request with its messages. Opening it marks your team's replies as read.
  Future<FeedbackThread> thread(String shortId) async {
    final j = await _get('items/${Uri.encodeComponent(shortId)}');
    final item = j['item'] as Map<String, dynamic>;
    final messages = [
      for (final m in (j['messages'] as List? ?? const []).cast<Map<String, dynamic>>())
        ThreadMessage(
          id: m['id'] as String, fromTeam: m['kind'] == 'vendor', author: m['author_name'] as String? ?? '', body: m['body'] as String? ?? '',
          createdAt: m['created_at'] as String,
          files: [
            for (final a in (m['attachments'] as List? ?? const []).cast<Map<String, dynamic>>())
              ThreadFile(id: a['id'] as String, name: a['filename'] as String, mime: a['content_type'] as String, size: a['size_bytes'] as int? ?? 0, url: a['url'] as String),
          ],
        ),
    ];
    final last = messages.where((m) => m.fromTeam).lastOrNull;
    if (last != null) {
      final seen = await _seen();
      if (last.createdAt.compareTo(seen[shortId] ?? '') > 0) {
        await storage.write('seen', jsonEncode({...seen, shortId: last.createdAt}));
        _changes.add(null);
      }
    }
    return FeedbackThread(
      shortId: item['short_id'] as String, title: item['title'] as String, type: FeedbackType.values.asNameMap()[item['type']],
      status: item['status'] as String, statusReason: item['status_reason'] as String?, merged: item['merged'] == true,
      team: (j['workspace'] as Map?)?['name'] as String? ?? '', messages: messages,
    );
  }

  /// Answers on a request. Sent at once, not queued: on an error, keep the
  /// customer's text and let them try again.
  Future<void> reply(String shortId, String body, {List<CrumbFile> files = const []}) async {
    final ids = <String>[];
    for (final f in files.take(maxFiles)) {
      final j = await _ask((h, w) => _multipart('uploads', File(f.path), f.mime, f.name ?? _name(f.mime, false), h, w, const Duration(seconds: 90)));
      ids.add(j['id'] as String);
    }
    await _ask((h, w) => _http.post(Uri.parse('$_base/api/v1/items/${Uri.encodeComponent(shortId)}'),
        headers: {...h, 'Content-Type': 'application/json'},
        body: jsonEncode({...w, 'body': _cut(body.trim(), 20000), if (ids.isNotEmpty) 'attachment_ids': ids})).timeout(const Duration(seconds: 30)));
  }

  /// Push notifications when your team replies. [token] is this phone's
  /// Firebase Cloud Messaging token. Call it after [identify], at each start
  /// and when Firebase hands out a new token.
  Future<void> registerPush(String token) => _device('POST', {
        'token': token, 'platform': context.platform ?? (Platform.isIOS ? 'ios' : 'android'),
        if (context.locale case final l?) 'locale': _cut(l, 16),
      });

  /// Call it at sign-out, before identify(null).
  Future<void> unregisterPush(String token) => _device('DELETE', {'token': token});

  Future<void> _device(String method, Map<String, dynamic> body) => _ask((h, w) async {
        final r = http.Request(method, Uri.parse('$_base/api/v1/devices'))
          ..headers.addAll({...h, 'Content-Type': 'application/json'})
          ..body = jsonEncode({...w, ...body});
        return http.Response.fromStream(await _http.send(r).timeout(const Duration(seconds: 30)));
      });

  /// Turns a recording into a filled-in form for the customer to check. Crumb
  /// stores nothing. It can take over a minute. When it fails, send the
  /// recording with [submitVoice] instead.
  Future<VoiceDraft> voiceDraft(CrumbFile recording) async {
    final j = await _ask((h, w) => _multipart('voice-drafts', File(recording.path), _audio(recording.mime), _name(_audio(recording.mime), true), h, w, const Duration(seconds: 100)));
    return VoiceDraft(FeedbackType.values.asNameMap()[j['type']], j['title'] as String? ?? '', j['body'] as String? ?? '');
  }

  Future<Map<String, String>> _seen() async {
    try { return (jsonDecode((await storage.read('seen')) ?? '{}') as Map).cast<String, String>(); } catch (_) { return {}; }
  }

  Future<List<_Queued>> _load() => _loading ??= () async {
        try {
          final list = jsonDecode((await storage.read('queue')) ?? '[]') as List;
          _queue = [for (final x in list) if (x is Map<String, dynamic> && x['ref'] is String && x['title'] is String) _Queued(x)];
        } catch (_) { /* unreadable: start empty */ }
        return _queue;
      }();

  // One write at a time, each with the newest queue.
  Future<void> _save() {
    final run = _saves.then((_) => storage.write('queue', jsonEncode([for (final i in _queue) i.json])));
    _saves = run.then((_) {}, onError: (_) {});
    return run.whenComplete(() { if (!_changes.isClosed) _changes.add(null); });
  }
}
