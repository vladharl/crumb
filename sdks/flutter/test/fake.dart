import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

/// A stand-in Crumb with two requests.
class FakeCrumb {
  bool online = true;
  bool voice = true;
  int expired = 0;
  Duration draft = const Duration(milliseconds: 500);
  int draftStatus = 200;
  final calls = <http.Request>[];
  final now = DateTime.now().toUtc();
  late final items = <Map<String, dynamic>>[
    _item('FB-12', 'The order screen freezes after a refund', 'bug', 'progress', const Duration(minutes: 9), [
      _msg('customer', 'Dana Reyes', 'I refunded order 1182, and the screen stopped answering. I had to close the app.', const Duration(hours: 5)),
      _msg('vendor', 'Marcus', 'Thanks Dana. Does it also happen when you refund only part of an order?', const Duration(minutes: 9)),
    ]),
    _item('FB-9', 'Can I export last month’s tips?', 'question', 'resolved', const Duration(days: 30), []),
  ];

  String _at(Duration ago) => now.subtract(ago).toIso8601String();
  Map<String, dynamic> _msg(String kind, String who, String body, Duration ago, [List<Map<String, dynamic>> files = const []]) =>
      {'id': 'm${body.hashCode}', 'kind': kind, 'author_name': who, 'body': body, 'created_at': _at(ago), 'attachments': files};
  Map<String, dynamic> _item(String id, String title, String type, String status, Duration ago, List<Map<String, dynamic>> messages) => {
    'short_id': id, 'title': title, 'type': type, 'status': status, 'turn': 'you', 'updated_at': _at(ago), 'messages': messages,
    'last_vendor_reply_at': messages.where((m) => m['kind'] == 'vendor').lastOrNull?['created_at'],
  };

  Iterable<Map<String, dynamic>> posted(String path) =>
      calls.where((c) => c.method == 'POST' && c.url.path == path).map((c) => jsonDecode(c.body) as Map<String, dynamic>);

  late final http.Client client = MockClient((r) async {
    calls.add(r);
    if (!online) throw http.ClientException('offline');
    http.Response json(int status, Object body) => http.Response.bytes(utf8.encode(jsonEncode(body)), status);
    if (expired > 0) { expired--; return json(401, {'error': 'jwt_expired'}); }
    final path = r.url.path;
    if (path == '/api/v1/me') return json(200, {'workspace': {'name': 'Plateful', 'accent': '#5B2EE5', 'voice': voice}});
    if (path == '/api/v1/devices') return json(200, {'ok': true});
    if (path == '/api/v1/uploads') return json(201, {'id': 'file-${calls.length}'});
    if (path == '/api/v1/voice-drafts') {
      await Future<void>.delayed(draft);
      return draftStatus == 200
          ? json(200, {'type': 'bug', 'title': 'Tips are missing from the daily report', 'body': 'Yesterday’s report shows no tips.'})
          : json(draftStatus, {'error': 'voice_failed'});
    }
    if (path == '/api/v1/items' && r.method == 'GET') return json(200, {'items': items});
    if (path == '/api/v1/items') {
      final b = jsonDecode(r.body) as Map<String, dynamic>;
      if (b['title'] == 'blocked') return json(403, {'error': 'submitter_blocked'});
      items.insert(0, _item('FB-20', b['title'] as String, b['type'] as String? ?? 'idea', 'open', Duration.zero, []));
      return json(201, {'short_id': 'FB-20'});
    }
    final item = items.firstWhere((i) => path == '/api/v1/items/${i['short_id']}');
    if (r.method == 'POST') {
      (item['messages'] as List).add(_msg('customer', 'Dana Reyes', (jsonDecode(r.body) as Map)['body'] as String, Duration.zero));
      return json(201, {});
    }
    return json(200, {'item': item, 'workspace': {'name': 'Plateful'}, 'messages': item['messages']});
  });
}
