// Colors and words for the ready-made screens. The iOS, Android and React
// Native SDKs follow the same rules.
import 'dart:ui' show Color;

import 'core.dart';
import 'strings.dart';

class Look {
  const Look._(this.fill, this.onFill, this.ground, this.card, this.ink, this.muted, this.line, this.alert, this.dark);

  final Color fill, onFill, ground, card, ink, muted, line, alert;
  final bool dark;

  /// The unread mark: the fill, unless that is hard to see on a card.
  Color get mark => contrast(fill, card) >= 3 ? fill : ink;

  // Stored for every workspace that never picked a color (the widget has the same rule).
  static const _stock = Color(0xFF2F5BFF);
  static const _green = Color(0xFF1D5540);
  static const _white = Color(0xFFFFFFFF);

  factory Look.of(String? accent, {required bool dark}) {
    final own = hex(accent);
    final picked = own == null || own == _stock ? _green : own;
    final ground = dark ? const Color(0xFF151816) : _white;
    final ink = dark ? const Color(0xFFEDEFEA) : const Color(0xFF18211C);
    // A color that would vanish on this ground gives way to the ink.
    final fill = contrast(picked, ground) >= 1.25 ? picked : ink;
    return Look._(
      fill, contrast(_white, fill) >= 4.5 ? _white : const Color(0xFF18211C), ground,
      dark ? const Color(0xFF212622) : const Color(0xFFF3F4F1), ink, dark ? const Color(0xFFA3ABA5) : const Color(0xFF5F6862),
      dark ? const Color(0xFF333A35) : const Color(0xFFDFE2DD), dark ? const Color(0xFFF08A95) : const Color(0xFFB3283A), dark,
    );
  }

  static Color? hex(String? s) {
    var h = s?.trim() ?? '';
    if (!h.startsWith('#')) return null;
    h = h.substring(1);
    if (h.length == 3) h = h.split('').map((c) => c + c).join();
    return RegExp(r'^[0-9a-fA-F]{6}$').hasMatch(h) ? Color(0xFF000000 | int.parse(h, radix: 16)) : null;
  }

  static double contrast(Color a, Color b) {
    final x = a.computeLuminance(), y = b.computeLuminance();
    return ((x > y ? x : y) + 0.05) / ((x > y ? y : x) + 0.05);
  }
}

/// The words for a language tag ("pt-BR", then "pt", then English).
class Words {
  Words._(this.tag) : _table = crumbStrings[tag]!;

  factory Words(String tag) {
    var k = tag.replaceAll('_', '-').toLowerCase();
    while (k.isNotEmpty) {
      for (final x in crumbStrings.keys) {
        if (x.toLowerCase() == k) return Words._(x);
      }
      final cut = k.lastIndexOf('-');
      k = cut < 0 ? '' : k.substring(0, cut);
    }
    return Words._('en');
  }

  final String tag;
  final Map<String, String> _table;

  String operator [](String key) => _table[key] ?? crumbStrings['en']![key] ?? key;

  String error(Object e) {
    final code = e is CrumbException ? e.code : '';
    return this[switch (code) {
      'offline' => 'errOffline',
      'submitter_blocked' => 'errBlocked',
      'file_too_large' => 'errTooBig',
      'missing_body' => 'errNoBody',
      'not_identified' => 'errSignIn',
      _ => code.startsWith('jwt_') ? 'errSignIn' : 'errServer',
    }];
  }
}
