// The ready-made screens: a list of the customer's requests, a form and a
// conversation, in your workspace's color.
//
// Photos and voice notes need a plugin, and your app probably has one. Give
// yours to CrumbScope and the buttons appear (README.md has examples).
import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import 'core.dart';
import 'look.dart';

/// Records a voice note, which Crumb turns into a filled-in form.
class CrumbRecorder {
  const CrumbRecorder({required this.start, required this.stop});

  /// false: the customer did not allow the microphone.
  final Future<bool> Function() start;

  /// The recording. Mono AAC (m4a) at 32 to 64 kbps is best.
  final Future<CrumbFile> Function() stop;
}

/// Put this around your app.
class CrumbScope extends StatefulWidget {
  const CrumbScope({
    super.key, required this.crumb, required this.child, this.accent, this.language, this.offerScreenshot = true, this.pickImages, this.recorder, this.openLink,
  });

  final Crumb crumb;
  final Widget child;

  /// Your color, such as "#5B2EE5". Null: the color picked in Crumb.
  final String? accent;

  /// A language tag, such as "fr". Null: the phone's language.
  final String? language;

  /// Offer a picture of the screen under the form. It is sent only when the customer adds it.
  final bool offerScreenshot;

  /// Lets the customer choose at most `max` photos.
  final Future<List<CrumbFile>> Function(int max)? pickImages;
  final CrumbRecorder? recorder;

  /// Opens a file from the conversation, for example with url_launcher.
  final void Function(Uri url)? openLink;

  @override
  State<CrumbScope> createState() => _CrumbScopeState();
}

class _CrumbScopeState extends State<CrumbScope> with WidgetsBindingObserver {
  final _picture = GlobalKey();
  final unread = ValueNotifier(false);
  final profile = ValueNotifier(const CrumbProfile());
  StreamSubscription<void>? _changes;
  Timer? _later;
  DateTime? _asked;
  bool _fresh = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _changes = widget.crumb.changes.listen((_) => _ask());
    widget.crumb.lastProfile().then((p) { if (mounted && p != null && !_fresh) profile.value = p; });
    unawaited(widget.crumb.flush());
    _ask();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    // The phone may have been offline when the last try failed.
    unawaited(widget.crumb.flush(force: true));
    _ask();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _changes?.cancel();
    _later?.cancel();
    unread.dispose();
    profile.dispose();
    super.dispose();
  }

  // Every save of the queue lands here, so ask the server at most every 5 s.
  void _ask() {
    if (_later?.isActive ?? false) return;
    final wait = _asked == null ? Duration.zero : const Duration(seconds: 5) - DateTime.now().difference(_asked!);
    _later = Timer(wait.isNegative ? Duration.zero : wait, () async {
      _asked = DateTime.now();
      try {
        final n = await widget.crumb.unreadCount();
        if (mounted) unread.value = n > 0;
        if (!_fresh) {
          final p = await widget.crumb.profile();
          _fresh = true;
          if (mounted) profile.value = p;
        }
      } on CrumbException {
        _asked = null;
      }
    });
  }

  Future<CrumbFile?> _shoot() async {
    if (!widget.offerScreenshot) return null;
    try {
      final box = _picture.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final image = await box.toImage(pixelRatio: 1600 / box.size.longestSide);
      final png = await image.toByteData(format: ui.ImageByteFormat.png);
      image.dispose();
      final f = File('${Directory.systemTemp.path}/crumb-${DateTime.now().microsecondsSinceEpoch}.png');
      await f.writeAsBytes(png!.buffer.asUint8List());
      return CrumbFile(f.path, mime: 'image/png');
    } catch (_) {
      return null;
    }
  }

  @override
  Widget build(BuildContext context) => _Scope(state: this, child: RepaintBoundary(key: _picture, child: widget.child));

  Look look(BuildContext context) =>
      Look.of(widget.accent ?? profile.value.accent, dark: (MediaQuery.maybePlatformBrightnessOf(context) ?? Theme.of(context).brightness) == Brightness.dark);
  Words get words => Words(widget.language ?? WidgetsBinding.instance.platformDispatcher.locale.toLanguageTag());
}

class _Scope extends InheritedWidget {
  const _Scope({required this.state, required super.child});
  final _CrumbScopeState state;
  @override
  bool updateShouldNotify(_Scope old) => true;
}

/// Opens the screens from your own button.
abstract final class CrumbScreens {
  static _CrumbScopeState _of(BuildContext context) {
    final s = context.dependOnInheritedWidgetOfExactType<_Scope>()?.state;
    if (s == null) throw FlutterError('Crumb: put CrumbScope around your app');
    return s;
  }

  static Future<void> open(BuildContext context) => _open(context, const _Home());
  static Future<void> openForm(BuildContext context) => _open(context, const _Form());
  static Future<void> openRequest(BuildContext context, String shortId) => _open(context, _Request(shortId));

  /// True when your team has answered and the customer has not read it yet.
  static ValueNotifier<bool> unread(BuildContext context) => _of(context).unread;

  static bool _opening = false;
  static Future<void> _open(BuildContext context, _Route first) async {
    if (_opening) return;
    _opening = true;
    final scope = _of(context);
    final nav = Navigator.of(context, rootNavigator: true);
    final CrumbFile? shot;
    try { shot = await scope._shoot(); } finally { _opening = false; }
    await nav.push(MaterialPageRoute<void>(fullscreenDialog: true, builder: (_) => _Screens(scope: scope, first: first, shot: shot)));
    if (shot != null) unawaited(File(shot.path).delete().then((_) {}, onError: (_) {}));
  }
}

/// A "Feedback" button that opens the screens, with a dot when your team has answered.
class CrumbButton extends StatelessWidget {
  const CrumbButton({super.key});

  @override
  Widget build(BuildContext context) {
    final scope = CrumbScreens._of(context);
    return ListenableBuilder(
      listenable: Listenable.merge([scope.unread, scope.profile]),
      builder: (context, _) {
        final look = scope.look(context), words = scope.words, unread = scope.unread.value;
        return Semantics(
          button: true, excludeSemantics: true, onTap: () => CrumbScreens.open(context),
          label: unread ? '${words['feedback']}, ${words['newReply']}' : words['feedback'],
          child: Material(
            color: look.fill, shape: const StadiumBorder(), clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: () => CrumbScreens.open(context),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 48),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Text(words['feedback'], style: _strong.copyWith(color: look.onFill)),
                    if (unread) Padding(padding: const EdgeInsetsDirectional.only(start: 8), child: _Dot(look.onFill)),
                  ]),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

// ── the screens ─────────────────────────────────────────────────────

sealed class _Route { const _Route(); }
class _Home extends _Route { const _Home(); }
class _Form extends _Route { const _Form(); }
class _Request extends _Route { const _Request(this.id); final String id; }

enum _Mic { off, recording, working }

const _text = TextStyle(fontSize: 16, height: 1.35);
const _small = TextStyle(fontSize: 15, height: 1.3);
const _strong = TextStyle(fontSize: 16, height: 1.35, fontWeight: FontWeight.w600);
const _strongSmall = TextStyle(fontSize: 15, height: 1.3, fontWeight: FontWeight.w600);

class _Screens extends StatefulWidget {
  const _Screens({required this.scope, required this.first, this.shot});
  final _CrumbScopeState scope;
  final _Route first;
  final CrumbFile? shot;
  @override
  State<_Screens> createState() => _ScreensState();
}

class _ScreensState extends State<_Screens> with WidgetsBindingObserver {
  Crumb get crumb => widget.scope.widget.crumb;
  late final Words words = widget.scope.words;
  late Look look;
  late _Route route = widget.first;
  StreamSubscription<void>? _changes;

  // Home
  List<MyRequest>? requests;
  List<WaitingReport> waiting = [];
  String? problem, notice;

  // Form. Kept while the customer looks at another screen.
  FeedbackType type = FeedbackType.idea;
  final title = TextEditingController(), details = TextEditingController(), answer = TextEditingController();
  final pictures = <CrumbFile>[], answerPictures = <CrumbFile>[];
  CrumbFile? voice;
  Duration voiceLength = Duration.zero;
  String? note, menu;
  bool busy = false;
  late CrumbFile? shot = widget.shot;

  _Mic mic = _Mic.off;
  final _clock = Stopwatch();
  Timer? _tick;
  int _take = 0;

  // Conversation
  FeedbackThread? thread;
  final _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _changes = crumb.changes.listen((_) => _loadWaiting());
    title.addListener(() { if (title.text.isNotEmpty && voice == null && note != null) setState(() => note = null); });
    // Someone is looking: don't make them wait for the next try.
    unawaited(crumb.flush(force: true));
    _load();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Never record in the background.
    if (state == AppLifecycleState.paused && mic == _Mic.recording) _stop();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _changes?.cancel();
    _tick?.cancel();
    if (mic == _Mic.recording) unawaited(widget.scope.widget.recorder!.stop().then((_) {}, onError: (_) {}));
    for (final c in [title, details, answer]) { c.dispose(); }
    _scroll.dispose();
    super.dispose();
  }

  void _set(VoidCallback f) { if (mounted) setState(f); }
  void _say(String s) {
    if (mounted) SemanticsService.sendAnnouncement(View.of(context), s, Directionality.of(context));
  }

  // ── moving ──

  bool get atFirst => route is _Home || identical(route, widget.first);

  void _go(_Route r) {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      problem = null;
      menu = null;
      if (r is _Form) notice = null;
      if (r is _Request && thread?.shortId != r.id) { thread = null; answer.clear(); answerPictures.clear(); }
      route = r;
    });
    _load();
  }

  void _back() {
    if (menu != null) return setState(() => menu = null);
    if (atFirst) { Navigator.of(context).pop(); return; }
    if (mic != _Mic.off) _cancel();
    _go(const _Home());
  }

  // ── loading ──

  Future<void> _load() async {
    final r = route;
    if (r is _Form) return;
    if (r is _Home) unawaited(_loadWaiting());
    try {
      if (r is _Request) {
        final t = await crumb.thread(r.id);
        if (identical(route, r)) { _set(() { thread = t; problem = null; }); _toEnd(); }
      } else {
        final mine = await crumb.myRequests();
        _set(() { requests = mine; problem = null; });
      }
    } on CrumbException catch (e) {
      if (identical(route, r)) _set(() => problem = words.error(e));
    }
  }

  Future<void> _loadWaiting() async {
    final now = await crumb.waiting();
    if (!mounted) return;
    final sent = now.length < waiting.length;
    setState(() => waiting = now);
    if (sent && route is _Home) unawaited(_load());
  }

  void _toEnd() => WidgetsBinding.instance.addPostFrameCallback((_) { if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent); });

  // ── form ──

  Future<void> _send() async {
    final t = title.text.trim(), b = details.text.trim(), rec = voice;
    if (t.isEmpty && rec == null) { setState(() => note = words['errNoTitle']); _say(note!); return; }
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() { note = null; busy = true; });
    try {
      final ref = rec == null
          ? await crumb.submit(type, t, body: b.isEmpty ? null : b, files: pictures)
          // Nobody wrote anything: Crumb reads the type from the recording too.
          : await crumb.submitVoice(rec, type: t.isEmpty && b.isEmpty ? null : type, title: t, body: b, files: pictures);
      await crumb.flush();
      final now = await crumb.state(ref);
      if (now.code != null) throw CrumbException(now.code!);
      if (!mounted) return;
      if (pictures.contains(widget.shot)) shot = null;
      busy = false;
      voice = null;
      pictures.clear();
      title.clear();
      details.clear();
      type = FeedbackType.idea;
      _go(const _Home());
      setState(() => notice = words[now.sent ? 'feedbackSent' : 'savedOffline']);
      _say(notice!);
    } on Exception catch (e) {
      _set(() { busy = false; note = words.error(e); });
      _say(words.error(e));
    }
  }

  Future<void> _photos(List<CrumbFile> into) async {
    try {
      final got = await widget.scope.widget.pickImages!(Crumb.maxFiles - into.length);
      _set(() => into.addAll(got.take(Crumb.maxFiles - into.length)));
    } catch (_) { /* the picker was closed */ }
  }

  // ── voice note: record, let Crumb fill in the form, the customer checks and sends ──

  Future<void> _record() async {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() => note = null);
    final bool ok;
    try { ok = await widget.scope.widget.recorder!.start(); } catch (_) { return _set(() => note = words['errServer']); }
    if (!ok) return _set(() => note = words['micDenied']);
    if (!mounted) { unawaited(widget.scope.widget.recorder!.stop()); return; }
    _clock..reset()..start();
    _tick = Timer.periodic(const Duration(milliseconds: 250), (_) { if (_clock.elapsed >= Crumb.maxVoice) { _stop(); } else { _set(() {}); } });
    setState(() => mic = _Mic.recording);
  }

  Future<void> _stop() async {
    if (mic != _Mic.recording) return;
    _tick?.cancel();
    _clock.stop();
    final take = ++_take;
    bool gone() => !mounted || take != _take;
    setState(() { mic = _Mic.working; voiceLength = _clock.elapsed; });
    final CrumbFile rec;
    try { rec = await widget.scope.widget.recorder!.stop(); } catch (_) {
      if (!gone()) setState(() { mic = _Mic.off; note = words['errServer']; });
      return;
    }
    if (gone()) return;
    if (voiceLength.inMilliseconds < 700) return setState(() => mic = _Mic.off);
    setState(() => voice = rec);
    _say(words['voiceWorking']);
    try {
      final d = await crumb.voiceDraft(rec);
      if (gone()) return;
      setState(() {
        mic = _Mic.off;
        type = d.type ?? type;
        // What the customer already typed stays.
        if (title.text.trim().isEmpty) title.text = d.title;
        details.text = [details.text.trim(), d.body.trim()].where((s) => s.isNotEmpty).join('\n\n');
      });
    } on CrumbException {
      if (gone()) return;
      // The recording stays attached and can go as it is.
      setState(() { mic = _Mic.off; note = words['voiceKept']; });
      _say(note!);
    }
  }

  void _cancel() {
    _take++;
    _tick?.cancel();
    if (mic == _Mic.recording) unawaited(widget.scope.widget.recorder!.stop().then((_) {}, onError: (_) {}));
    setState(() { mic = _Mic.off; voice = null; });
  }

  // ── conversation ──

  Future<void> _answer(String id) async {
    if (answer.text.trim().isEmpty && answerPictures.isEmpty) return;
    setState(() { busy = true; problem = null; });
    try {
      await crumb.reply(id, answer.text, files: answerPictures);
      answer.clear();
      answerPictures.clear();
      await _load();
    } on CrumbException catch (e) {
      _set(() => problem = words.error(e));
      _say(words.error(e));
    }
    _set(() => busy = false);
  }

  // ── drawing ──

  @override
  Widget build(BuildContext context) {
    look = widget.scope.look(context);
    final r = route;
    final heading = switch (r) {
      _Home() => words['yourFeedback'],
      _Form() => words['shareFeedback'],
      _Request() => thread?.title ?? requests?.where((x) => x.shortId == r.id).firstOrNull?.title ?? '',
    };
    final theme = ThemeData(
      brightness: look.dark ? Brightness.dark : Brightness.light, scaffoldBackgroundColor: look.ground,
      textSelectionTheme: TextSelectionThemeData(cursorColor: look.ink, selectionColor: look.fill.withValues(alpha: 0.3), selectionHandleColor: look.fill),
    );
    final page = PopScope(
      canPop: atFirst && menu == null,
      onPopInvokedWithResult: (did, _) { if (!did) _back(); },
      child: Theme(
        data: theme,
        child: Scaffold(
          body: SafeArea(
            child: DefaultTextStyle(
              style: theme.textTheme.bodyMedium!.merge(_text).copyWith(color: look.ink, letterSpacing: 0),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 56),
                  child: Row(children: [
                    const SizedBox(width: 4),
                    _tool(atFirst ? Icons.close : Icons.arrow_back_ios_new, words[atFirst ? 'close' : 'back'], _back),
                    const SizedBox(width: 4),
                    Expanded(child: Semantics(header: true, child: Text(heading, maxLines: 1, overflow: TextOverflow.ellipsis, style: _strong.copyWith(fontSize: 18)))),
                    const SizedBox(width: 16),
                  ]),
                ),
                ...switch (r) { _Home() => _home(), _Form() => _form(), _Request() => _conversation(r.id) },
              ]),
            ),
          ),
        ),
      ),
    );
    if (Localizations.of<MaterialLocalizations>(context, MaterialLocalizations) != null) return page;
    // An app without Material.
    return Localizations(
      locale: const Locale('en'),
      delegates: const [DefaultMaterialLocalizations.delegate, DefaultWidgetsLocalizations.delegate],
      child: page,
    );
  }

  List<Widget> _home() => [
    Expanded(
      child: RefreshIndicator(
        color: look.onFill, backgroundColor: look.fill, onRefresh: _load,
        child: ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8), children: [
          if (notice != null)
            Container(
              margin: const EdgeInsets.only(bottom: 10), padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(border: Border.all(color: look.line), borderRadius: BorderRadius.circular(14)),
              child: Text(notice!, style: _strongSmall),
            ),
          for (final w in waiting) _row(w.title, words['waiting']),
          if (requests != null) ...[
            for (final r in requests!)
              _row(r.title, r.unread ? words['newReply'] : '${words['status_${r.status}']} · ${_when(r.updatedAt)}', unread: r.unread, open: () => _go(_Request(r.shortId))),
            if (requests!.isEmpty && waiting.isEmpty)
              Padding(padding: const EdgeInsets.only(top: 72), child: Text(words['noRequests'], textAlign: TextAlign.center, style: TextStyle(color: look.muted))),
          ] else if (problem != null) _failure(problem!) else _wait(),
        ]),
      ),
    ),
    Padding(padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12), child: _main(words['shareFeedback'], () => _go(const _Form()), height: 52)),
  ];

  Widget _row(String title, String line, {bool unread = false, VoidCallback? open}) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Material(
      color: look.card, borderRadius: BorderRadius.circular(14), clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: open,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
          child: Row(children: [
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, maxLines: 2, overflow: TextOverflow.ellipsis, style: _strong.copyWith(color: look.ink)),
              const SizedBox(height: 3),
              Text(line, style: (unread ? _strongSmall : _small).copyWith(color: unread ? look.ink : look.muted)),
            ])),
            if (unread) Padding(padding: const EdgeInsetsDirectional.only(start: 12), child: _Dot(look.mark)),
          ]),
        ),
      ),
    ),
  );

  List<Widget> _form() {
    final open = mic == _Mic.off && !busy;
    final pick = widget.scope.widget.pickImages;
    return [
      Expanded(
        child: Stack(children: [
          Column(children: [
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: Semantics(
                      button: true, enabled: open, excludeSemantics: true, label: '${words['type']}: ${words['type_${type.name}']}',
                      onTap: open ? () => _menu('type') : null,
                      child: Material(
                        color: look.card, borderRadius: BorderRadius.circular(12), clipBehavior: Clip.antiAlias,
                        child: InkWell(
                          onTap: open ? () => _menu('type') : null,
                          child: Container(
                            constraints: const BoxConstraints(minHeight: 48), padding: const EdgeInsetsDirectional.only(start: 14, end: 8),
                            child: Row(mainAxisSize: MainAxisSize.min, children: [
                              Text(words['type_${type.name}'], style: _strongSmall.copyWith(color: look.ink)),
                              Icon(Icons.expand_more, color: look.muted, size: 22),
                            ]),
                          ),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 8),
                  _field(title, words['title'], open, size: 19, max: 300, decoration: UnderlineInputBorder(borderSide: BorderSide(color: look.line))),
                  _field(details, words['details'], open, lines: 5, max: 20000),
                  _attachments(pictures, open, rec: voice),
                  if (note != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(note!, style: _small.copyWith(color: look.alert))),
                ]),
              ),
            ),
            _bar(switch (mic) {
              _Mic.recording => [
                Padding(padding: const EdgeInsets.symmetric(horizontal: 10), child: _Dot(look.alert, 12)),
                Expanded(child: Text(_time(_clock.elapsed), style: _strong)),
                _main(words['stop'], _stop),
              ],
              _Mic.working => [
                Padding(padding: const EdgeInsets.symmetric(horizontal: 10), child: _spinner(look.muted)),
                Expanded(child: Text(words['voiceWorking'], style: _small)),
                _quiet(words['cancel'], _cancel),
              ],
              _Mic.off => [
                if (pick != null || shot != null)
                  _tool(Icons.image_outlined, words['addPhoto'], !open || pictures.length >= Crumb.maxFiles || (pick == null && pictures.contains(shot)) ? null : () {
                    final left = shot != null && !pictures.contains(shot);
                    if (left && pick != null) { _menu('photo'); } else if (left) { setState(() => pictures.add(shot!)); } else { _photos(pictures); }
                  }),
                if (widget.scope.widget.recorder != null && widget.scope.profile.value.voice && voice == null)
                  _tool(Icons.mic_none, words['voiceNote'], open ? _record : null),
                const Spacer(),
                _main(words[busy ? 'sending' : 'send'], open ? _send : null),
              ],
            }),
          ]),
          if (menu != null) ...[
            Positioned.fill(child: ExcludeSemantics(child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: () => setState(() => menu = null)))),
            PositionedDirectional(
              start: 16, top: menu == 'type' ? 62 : null, bottom: menu == 'photo' ? 68 : null,
              // A small menu of our own.
              child: Material(
                color: look.ground, elevation: 8, shadowColor: Colors.black45, surfaceTintColor: Colors.transparent,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: look.line)),
                child: Container(
                  width: 230, padding: const EdgeInsets.all(6),
                  child: Column(mainAxisSize: MainAxisSize.min, children: menu == 'type'
                      ? [for (final t in FeedbackType.values) _choice(words['type_${t.name}'], () => type = t, on: t == type)]
                      : [
                          _choice(words['thisScreen'], () => pictures.add(shot!), picture: shot),
                          _choice(words['photoLibrary'], () => _photos(pictures)),
                        ]),
                ),
              ),
            ),
          ],
        ]),
      ),
    ];
  }

  void _menu(String m) {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() => menu = m);
  }

  Widget _choice(String label, VoidCallback pick, {bool on = false, CrumbFile? picture}) => MergeSemantics(
    child: Semantics(
      selected: on,
      child: Material(
        color: on ? look.card : look.ground, borderRadius: BorderRadius.circular(10), clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () => setState(() { menu = null; pick(); }),
          child: Container(
            constraints: const BoxConstraints(minHeight: 50), padding: const EdgeInsets.symmetric(horizontal: 12),
            child: Row(children: [
              if (picture != null)
                Padding(
                  padding: const EdgeInsetsDirectional.only(end: 12),
                  child: ClipRRect(borderRadius: BorderRadius.circular(5), child: Image.file(File(picture.path), width: 24, height: 40, fit: BoxFit.cover, excludeFromSemantics: true)),
                ),
              Expanded(child: Text(label, style: (on ? _strong : _text).copyWith(color: look.ink))),
              if (on) Icon(Icons.check, size: 20, color: look.ink),
            ]),
          ),
        ),
      ),
    ),
  );

  Widget _attachments(List<CrumbFile> files, bool open, {CrumbFile? rec}) {
    if (files.isEmpty && rec == null) return const SizedBox.shrink();
    Widget removable(Widget child, String name, VoidCallback remove) => SizedBox(
      height: 90,
      child: Stack(children: [
        Padding(padding: const EdgeInsetsDirectional.only(top: 18, end: 18), child: child),
        // A 48 px target around a small cross on the corner.
        if (open)
          PositionedDirectional(
            top: 0, end: 0,
            child: Semantics(
              button: true, label: '${words['remove']}: $name', excludeSemantics: true, onTap: () => setState(remove),
              child: GestureDetector(
                behavior: HitTestBehavior.opaque, onTap: () => setState(remove),
                child: SizedBox.square(dimension: 48, child: Align(
                  alignment: const Alignment(0.1, -0.1),
                  child: Container(width: 24, height: 24, decoration: BoxDecoration(color: look.ink, shape: BoxShape.circle), child: Icon(Icons.close, size: 15, color: look.ground)),
                )),
              ),
            ),
          ),
      ]),
    );
    return SizedBox(
      height: 90,
      child: ListView(scrollDirection: Axis.horizontal, children: [
        if (rec != null)
          removable(
            Container(
              height: 72, padding: const EdgeInsets.symmetric(horizontal: 16), decoration: BoxDecoration(color: look.card, borderRadius: BorderRadius.circular(12)),
              child: Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.mic_none, size: 20, color: look.ink), const SizedBox(width: 6), Text(_time(voiceLength), style: _strongSmall)]),
            ),
            words['voiceNote'], () { voice = null; note = null; },
          ),
        for (final (i, f) in files.indexed)
          removable(
            Container(
              // The outline shows a white picture on a white form.
              foregroundDecoration: BoxDecoration(border: Border.all(color: look.line), borderRadius: BorderRadius.circular(12)),
              decoration: BoxDecoration(color: look.card, borderRadius: BorderRadius.circular(12)), clipBehavior: Clip.antiAlias,
              child: Image.file(File(f.path), width: 72, height: 72, cacheWidth: 288, fit: BoxFit.cover, semanticLabel: '${words['photoLibrary']} ${i + 1}', errorBuilder: (_, _, _) => const SizedBox.square(dimension: 72)),
            ),
            '${words['photoLibrary']} ${i + 1}', () => files.remove(f),
          ),
      ]),
    );
  }

  List<Widget> _conversation(String id) {
    final t = thread;
    if (t == null) return [Expanded(child: ListView(children: [problem == null ? _wait() : _failure(problem!)]))];
    return [
      Expanded(
        child: SingleChildScrollView(
          controller: _scroll, padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5), decoration: BoxDecoration(color: look.card, borderRadius: BorderRadius.circular(14)),
                child: Text(words['status_${t.status}'], style: _strongSmall),
              ),
            ),
            if (t.statusReason != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(t.statusReason!, style: _small.copyWith(color: look.muted))),
            if (t.messages.isEmpty) Padding(padding: const EdgeInsets.only(top: 20), child: Text(words['noMessages'], style: _small.copyWith(color: look.muted))),
            for (final m in t.messages) _bubble(m),
          ]),
        ),
      ),
      Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          _attachments(answerPictures, !busy),
          if (problem != null) Text(problem!, style: _small.copyWith(color: look.alert)),
        ]),
      ),
      _bar(crossAxis: CrossAxisAlignment.end, [
        if (widget.scope.widget.pickImages != null)
          _tool(Icons.image_outlined, words['addPhoto'], busy || answerPictures.length >= Crumb.maxFiles ? null : () => _photos(answerPictures)),
        const SizedBox(width: 4),
        Expanded(
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 16), decoration: BoxDecoration(color: look.card, borderRadius: BorderRadius.circular(24)),
            child: _field(answer, words['replyHint'], !busy, lines: 1, most: 5, max: 20000),
          ),
        ),
        const SizedBox(width: 8),
        Semantics(
          button: true, label: words['send'], excludeSemantics: true, onTap: busy ? null : () => _answer(id),
          child: Material(
            color: look.fill, shape: const CircleBorder(), clipBehavior: Clip.antiAlias,
            child: InkWell(onTap: busy ? null : () => _answer(id), child: SizedBox.square(dimension: 48, child: Center(child: busy ? _spinner(look.onFill) : Icon(Icons.arrow_upward, color: look.onFill)))),
          ),
        ),
      ]),
    ];
  }

  Widget _bubble(ThreadMessage m) {
    final team = m.fromTeam;
    return Padding(
      padding: EdgeInsetsDirectional.only(top: 16, start: team ? 0 : 40, end: team ? 40 : 0),
      child: Column(crossAxisAlignment: team ? CrossAxisAlignment.start : CrossAxisAlignment.end, children: [
        Padding(padding: const EdgeInsets.symmetric(horizontal: 4), child: Text(team ? '${m.author} · ${_when(m.createdAt)}' : _when(m.createdAt), style: TextStyle(fontSize: 13, color: look.muted))),
        const SizedBox(height: 5),
        if (m.body.trim().isNotEmpty)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10), decoration: BoxDecoration(color: team ? look.card : look.fill, borderRadius: BorderRadius.circular(18)),
            child: SelectableText(m.body, style: _text.copyWith(color: team ? look.ink : look.onFill)),
          ),
        for (final f in m.files) Padding(padding: const EdgeInsets.only(top: 6), child: _attachment(f)),
      ]),
    );
  }

  Widget _attachment(ThreadFile f) {
    final open = widget.scope.widget.openLink;
    final audio = f.mime.startsWith('audio/');
    return Semantics(
      label: f.name, link: open != null, excludeSemantics: true,
      child: GestureDetector(
        onTap: open == null ? null : () { final u = Uri.tryParse(f.url); if (u != null) open(u); },
        child: f.mime.startsWith('image/')
            ? ClipRRect(borderRadius: BorderRadius.circular(14), child: ColoredBox(
                color: look.card, child: Image.network(f.url, width: 180, height: 180, fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox.square(dimension: 180))))
            : Container(
                constraints: const BoxConstraints(minHeight: 48), padding: const EdgeInsets.symmetric(horizontal: 14), decoration: BoxDecoration(color: look.card, borderRadius: BorderRadius.circular(14)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(audio ? Icons.mic_none : Icons.insert_drive_file_outlined, size: 20, color: look.ink),
                  const SizedBox(width: 8),
                  Flexible(child: Text(audio ? words['voiceNote'] : f.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: _strongSmall)),
                ]),
              ),
      ),
    );
  }

  // ── parts ──

  Widget _bar(List<Widget> children, {CrossAxisAlignment crossAxis = CrossAxisAlignment.center}) =>
      Padding(padding: const EdgeInsetsDirectional.fromSTEB(8, 8, 12, 8), child: Row(crossAxisAlignment: crossAxis, children: children));

  Widget _field(TextEditingController c, String hint, bool on, {double size = 16, int lines = 1, int? most, required int max, InputBorder decoration = InputBorder.none}) => TextField(
    controller: c, enabled: on, minLines: lines, maxLines: most ?? (lines == 1 ? 1 : null), maxLength: max, textCapitalization: TextCapitalization.sentences,
    style: _text.copyWith(fontSize: size, color: look.ink),
    decoration: InputDecoration(
      hintText: hint, hintStyle: TextStyle(color: look.muted), counterText: '', contentPadding: const EdgeInsets.symmetric(vertical: 13), isDense: true,
      border: decoration, enabledBorder: decoration, focusedBorder: decoration, disabledBorder: decoration,
    ),
  );

  Widget _tool(IconData icon, String name, VoidCallback? tap) => Semantics(
    button: true, enabled: tap != null, label: name, excludeSemantics: true, onTap: tap,
    child: InkResponse(onTap: tap, radius: 24, child: SizedBox.square(dimension: 48, child: Icon(icon, size: 23, color: look.ink.withValues(alpha: tap == null ? 0.4 : 1)))),
  );

  Widget _main(String label, VoidCallback? tap, {double height = 48}) => Opacity(
    opacity: tap == null ? 0.6 : 1,
    child: Material(
      color: look.fill, borderRadius: BorderRadius.circular(14), clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: tap,
        child: Container(
          constraints: BoxConstraints(minHeight: height), padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 8),
          child: Center(widthFactor: 1, heightFactor: 1, child: Text(label, style: _strong.copyWith(color: look.onFill))),
        ),
      ),
    ),
  );

  Widget _quiet(String label, VoidCallback tap) => InkWell(
    onTap: tap, borderRadius: BorderRadius.circular(14),
    child: Container(constraints: const BoxConstraints(minHeight: 48), padding: const EdgeInsets.symmetric(horizontal: 12), child: Center(widthFactor: 1, heightFactor: 1, child: Text(label, style: _strong.copyWith(color: look.ink)))),
  );

  Widget _failure(String s) => Padding(
    padding: const EdgeInsets.fromLTRB(24, 48, 24, 0),
    child: Column(children: [
      Text(s, textAlign: TextAlign.center, style: TextStyle(color: look.muted)),
      _quiet(words['tryAgain'], () { setState(() => problem = null); _load(); }),
    ]),
  );

  Widget _wait() => Padding(padding: const EdgeInsets.only(top: 48), child: Center(child: _spinner(look.muted)));
  Widget _spinner(Color c) => SizedBox.square(dimension: 22, child: CircularProgressIndicator(strokeWidth: 2.5, color: c));

  // The time today, the date before that, the way the phone writes them.
  String _when(String iso) {
    final d = DateTime.tryParse(iso)?.toLocal();
    if (d == null) return '';
    final m = MaterialLocalizations.of(context), now = DateTime.now();
    return DateUtils.isSameDay(d, now)
        ? m.formatTimeOfDay(TimeOfDay.fromDateTime(d), alwaysUse24HourFormat: MediaQuery.alwaysUse24HourFormatOf(context)) : m.formatShortMonthDay(d);
  }
}

class _Dot extends StatelessWidget {
  const _Dot(this.color, [this.size = 10]);
  final Color color;
  final double size;
  @override
  Widget build(BuildContext context) => Container(width: size, height: size, decoration: BoxDecoration(color: color, shape: BoxShape.circle));
}

String _time(Duration d) => '${d.inMinutes}:${(d.inSeconds % 60).toString().padLeft(2, '0')}';
