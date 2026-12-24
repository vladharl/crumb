// The ready-made screens: a list of the customer's requests, a form and a
// conversation, in your workspace's color. Plain React Native, no native module.
//
//   <CrumbProvider crumb={crumb}>
//     <App />
//   </CrumbProvider>
//
//   <CrumbButton />                               anywhere inside
//   const { open, openForm, openRequest } = useCrumb();
//
// Pictures and voice notes need a native module, and your app probably has one.
// Pass yours and the buttons appear (README.md has these for Expo and others):
//
//   pickImages     lets the customer choose photos
//   captureScreen  a picture of the screen under the form
//   recorder       records a voice note, which Crumb turns into a filled-in form
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator, AppState, Image, Keyboard, Linking, Modal, Platform, Pressable, RefreshControl, ScrollView,
  StyleSheet, Text, TextInput, View, useColorScheme, useWindowDimensions, type StyleProp, type ViewStyle,
} from "react-native";
import { Crumb, CrumbError, MAX_FILES, MAX_VOICE_MS, type FeedbackType, type FileInput, type MyRequest, type Thread, type ThreadMessage } from "./core";
import { ICONS, type IconName } from "./icons";
import { lookOf, wordsOf, type Look, type Words } from "./look";

export type Recorder = {
  // false: the customer did not allow the microphone.
  start(): Promise<boolean | void>;
  // mono AAC (m4a) at 32 to 64 kbps is best.
  stop(): Promise<{ uri: string; mime?: string }>;
};

export type CrumbProviderProps = {
  crumb: Crumb;
  children?: React.ReactNode;
  accent?: string; // your color, such as "#5B2EE5". Left out: the color picked in Crumb.
  language?: string; // such as "fr". Left out: the phone's language.
  pickImages?: (max: number) => Promise<FileInput[]>;
  captureScreen?: () => Promise<string>;
  recorder?: Recorder;
};

type Route = { at: "home" } | { at: "form" } | { at: "request"; id: string };
type Api = { open(): void; openForm(): void; openRequest(shortId: string): void };
type Shared = Api & { crumb: Crumb; look: Look; words: Words; unread: boolean };
type Kit = { look: Look; words: Words };

const Ctx = createContext<Shared | null>(null);

function useShared(): Shared {
  const c = useContext(Ctx);
  if (!c) throw new Error("Crumb: put <CrumbProvider> around your app");
  return c;
}

/** Opens the screens from your own button. `unread` is true when your team has answered. */
export function useCrumb(): Api & { unread: boolean } {
  const { open, openForm, openRequest, unread } = useShared();
  return { open, openForm, openRequest, unread };
}

function phoneLanguage(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().locale; } catch { return "en"; }
}

export function CrumbProvider(props: CrumbProviderProps) {
  const { crumb, children, accent, language, captureScreen } = props;
  const dark = useColorScheme() === "dark";
  const [saved, setSaved] = useState<{ accent: string | null; voice: boolean }>({ accent: null, voice: false });
  const [unread, setUnread] = useState(false);
  const [first, setFirst] = useState<Route | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const opening = useRef(false);
  const look = useMemo(() => lookOf(accent ?? saved.accent, dark), [accent, saved.accent, dark]);
  const words = useMemo(() => wordsOf(language ?? phoneLanguage()), [language]);

  useEffect(() => {
    let on = true, last = 0, fresh = false;
    let later: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      later = undefined;
      last = Date.now();
      try {
        const n = await crumb.unreadCount();
        if (!on) return;
        setUnread(n > 0);
        if (!fresh) { fresh = true; const p = await crumb.profile(); if (on) setSaved(p); }
      } catch { last = 0; }
    };
    // Every save of the queue lands here, so ask the server at most every 5 s.
    const ask = () => { if (on && !later) later = setTimeout(() => void refresh(), Math.max(0, last + 5_000 - Date.now())); };
    void crumb.lastProfile().then(p => { if (on && p && !fresh) setSaved(p); });
    ask();
    const undo = crumb.subscribe(ask);
    const app = AppState.addEventListener("change", s => { if (s === "active") ask(); });
    return () => { on = false; clearTimeout(later); undo(); app.remove(); };
  }, [crumb]);

  const show = useCallback(async (r: Route) => {
    if (opening.current) return;
    opening.current = true;
    try {
      // Taken before the form covers the screen. Sent only when the customer adds it.
      const uri = captureScreen
        ? await Promise.race([captureScreen(), new Promise<null>(r => setTimeout(() => r(null), 1_000))]).catch(() => null) : null;
      setShot(uri);
      setFirst(r);
    } finally { opening.current = false; }
  }, [captureScreen]);

  const api = useMemo<Api>(() => ({
    open: () => void show({ at: "home" }),
    openForm: () => void show({ at: "form" }),
    openRequest: id => void show({ at: "request", id }),
  }), [show]);
  const value = useMemo(() => ({ ...api, crumb, look, words, unread }), [api, crumb, look, words, unread]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {first ? <Screens {...props} first={first} shot={shot} voiceOn={saved.voice} look={look} words={words} close={() => setFirst(null)} /> : null}
    </Ctx.Provider>
  );
}

/** A "Feedback" button that opens the screens, with a dot when your team has answered. */
export function CrumbButton({ style }: { style?: StyleProp<ViewStyle> }) {
  const { open, look, words, unread } = useShared();
  return (
    <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={unread ? `${words.t("feedback")}, ${words.t("newReply")}` : words.t("feedback")}
      style={({ pressed }) => [s.launcher, { backgroundColor: look.fill, opacity: pressed ? 0.85 : 1 }, style]}>
      <Text style={[s.strong, { color: look.onFill }]}>{words.t("feedback")}</Text>
      {unread ? <View style={[s.dot, { backgroundColor: look.onFill, marginLeft: 8 }]} /> : null}
    </Pressable>
  );
}

// ── the screens ─────────────────────────────────────────────────────

type Voice = { uri: string; mime?: string; ms: number };
type Draft = { type: FeedbackType; title: string; details: string; pictures: FileInput[]; voice: Voice | null };
const EMPTY: Draft = { type: "idea", title: "", details: "", pictures: [], voice: null };
const PAD = Platform.OS === "ios" && Platform.isPad;

function Screens(p: CrumbProviderProps & Kit & { first: Route; shot: string | null; voiceOn: boolean; close: () => void }) {
  const { crumb, look, words, first, close } = p;
  const kit = { look, words };
  const { t } = words;
  const [route, setRoute] = useState<Route>(first);
  const [requests, setRequests] = useState<MyRequest[] | null>(null);
  const [waiting, setWaiting] = useState<Array<{ ref: string; title: string }>>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY); // kept while the customer looks at another screen
  const [thread, setThread] = useState<Thread | null>(null);
  const [answer, setAnswer] = useState<{ body: string; pictures: FileInput[] }>({ body: "", pictures: [] });
  const [mic, setMic] = useState<"off" | "recording" | "working">("off");
  const stopMic = useRef<() => void>(() => undefined);
  const alive = useRef(true);
  const at = useRef(route);
  at.current = route;
  const keyboard = useKeyboard();

  const loadHome = useCallback(async () => {
    try {
      const mine = await crumb.myRequests();
      if (alive.current) { setRequests(mine); setProblem(null); }
    } catch (e) { if (alive.current && at.current.at === "home") setProblem(words.error(e)); }
  }, [crumb, words]);

  const loadThread = useCallback(async (id: string) => {
    const here = () => alive.current && at.current.at === "request" && at.current.id === id;
    try {
      const got = await crumb.thread(id);
      if (here()) { setThread(got); setProblem(null); }
    } catch (e) { if (here()) setProblem(words.error(e)); }
  }, [crumb, words]);

  useEffect(() => {
    alive.current = true;
    let before = 0;
    const count = async () => {
      const now = await crumb.waiting();
      if (!alive.current) return;
      setWaiting(now);
      if (now.length < before && at.current.at === "home") void loadHome();
      before = now.length;
    };
    void count();
    // Someone is looking: don't make them wait for the next try.
    void crumb.flush({ force: true }).catch(() => undefined);
    const undo = crumb.subscribe(() => void count());
    return () => { alive.current = false; undo(); stopMic.current(); };
  }, [crumb, loadHome]);

  useEffect(() => {
    setProblem(null);
    if (route.at === "home") void loadHome();
    if (route.at === "request") void loadThread(route.id);
  }, [route, loadHome, loadThread]);

  const go = (r: Route) => {
    Keyboard.dismiss();
    if (r.at === "form") setNotice(null);
    if (r.at === "request" && thread?.shortId !== r.id) { setThread(null); setAnswer({ body: "", pictures: [] }); }
    setRoute(r);
  };
  const atFirst = route.at === "home" || route === first;
  const back = () => {
    if (atFirst) return close();
    stopMic.current();
    go({ at: "home" });
  };
  const dirty = !!(draft.title || draft.details || draft.pictures.length || draft.voice || mic !== "off" || answer.body || answer.pictures.length);

  const title = route.at === "home" ? t("yourFeedback") : route.at === "form" ? t("shareFeedback")
    : thread?.title ?? requests?.find(r => r.shortId === route.id)?.title ?? "";

  return (
    <Modal visible animationType="slide" presentationStyle={PAD ? "fullScreen" : "pageSheet"}
      // Android: the back button. iPhone: a swipe down, which must not lose what the customer wrote.
      onRequestClose={() => { if (Platform.OS === "android") back(); else if (!dirty) close(); }}>
      <View style={[s.page, { backgroundColor: look.ground, paddingBottom: keyboard || (Platform.OS === "ios" ? 24 : 0), paddingTop: PAD ? 24 : 0 }]}>
        <View style={s.header}>
          <Tool icon={atFirst ? "close" : "back"} name={t(atFirst ? "close" : "back")} look={look} onPress={back} />
          <Text accessibilityRole="header" numberOfLines={1} style={[s.heading, { color: look.ink }]}>{title}</Text>
        </View>
        {route.at === "home" ? (
          <Home {...kit} requests={requests} waiting={waiting} problem={problem} notice={notice} reload={loadHome}
            retry={() => { setProblem(null); void loadHome(); }} go={go} />
        ) : route.at === "form" ? (
          <Form {...p} draft={draft} setDraft={setDraft} mic={mic} setMic={setMic} stopMic={stopMic} sent={n => { setDraft(EMPTY); go({ at: "home" }); setNotice(n); }} />
        ) : (
          <Conversation {...p} id={route.id} thread={thread} problem={problem} setProblem={setProblem} answer={answer} setAnswer={setAnswer}
            reload={() => loadThread(route.id)} />
        )}
      </View>
    </Modal>
  );
}

// How far the keyboard covers a sheet that ends at the bottom of the screen.
// Android resizes the window by itself.
function useKeyboard(): number {
  const { height } = useWindowDimensions();
  const [top, setTop] = useState<number | null>(null);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const a = Keyboard.addListener("keyboardWillChangeFrame", e => setTop(e.endCoordinates.screenY));
    const b = Keyboard.addListener("keyboardWillHide", () => setTop(null));
    return () => { a.remove(); b.remove(); };
  }, []);
  return top === null ? 0 : Math.max(0, height - top);
}

function Home({ look, words, requests, waiting, problem, notice, reload, retry, go }: Kit & {
  requests: MyRequest[] | null; waiting: Array<{ ref: string; title: string }>; problem: string | null; notice: string | null;
  reload: () => Promise<void>; retry: () => void; go: (r: Route) => void;
}) {
  const { t } = words;
  const [pulling, setPulling] = useState(false);
  const pull = async () => { setPulling(true); await reload(); setPulling(false); };
  return (
    <>
      <ScrollView style={s.fill} contentContainerStyle={s.body} refreshControl={<RefreshControl refreshing={pulling} onRefresh={pull} tintColor={look.muted} />}>
        {notice ? (
          <View style={[s.banner, { borderColor: look.line }]}>
            <Text accessibilityLiveRegion="polite" accessibilityRole="alert" style={[s.strongSmall, { color: look.ink }]}>{notice}</Text>
          </View>
        ) : null}
        {waiting.map(w => <Row key={w.ref} title={w.title} line={t("waiting")} look={look} />)}
        {requests ? requests.map(r => (
          <Row key={r.shortId} title={r.title} look={look} unread={r.unread} onPress={() => go({ at: "request", id: r.shortId })}
            line={r.unread ? t("newReply") : `${t(`status_${r.status}`)} · ${ago(r.updatedAt, words.tag)}`} />
        )) : problem ? <Failure text={problem} again={t("tryAgain")} look={look} onPress={retry} />
          : <ActivityIndicator color={look.muted} style={{ marginTop: 48 }} />}
        {requests && !requests.length && !waiting.length ? <Text style={[s.text, s.empty, { color: look.muted }]}>{t("noRequests")}</Text> : null}
      </ScrollView>
      <View style={s.foot}><Main label={t("shareFeedback")} look={look} wide onPress={() => go({ at: "form" })} /></View>
    </>
  );
}

function Row({ title, line, unread, look, onPress }: { title: string; line: string; unread?: boolean; look: Look; onPress?: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? "button" : undefined}
      style={({ pressed }) => [s.row, { backgroundColor: look.card, opacity: pressed ? 0.7 : 1 }]}>
      <View style={s.fill}>
        <Text numberOfLines={2} style={[s.strong, { color: look.ink }]}>{title}</Text>
        <Text style={[unread ? s.strongSmall : s.small, { color: unread ? look.ink : look.muted, marginTop: 3 }]}>{line}</Text>
      </View>
      {unread ? <View style={[s.dot, { backgroundColor: look.mark, marginLeft: 12 }]} /> : null}
    </Pressable>
  );
}

function Form({ crumb, look, words, shot, voiceOn, recorder, pickImages, draft, setDraft, mic, setMic, stopMic, sent }: CrumbProviderProps & Kit & {
  shot: string | null; voiceOn: boolean; draft: Draft; setDraft: React.Dispatch<React.SetStateAction<Draft>>;
  mic: "off" | "recording" | "working"; setMic: (m: "off" | "recording" | "working") => void;
  stopMic: React.MutableRefObject<() => void>; sent: (notice: string) => void;
}) {
  const { t } = words;
  const [menu, setMenu] = useState<"type" | "photo" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(0);
  const started = useRef(0);
  const finish = useRef<() => void>(() => undefined);
  const open = mic === "off" && !busy;
  const set = (d: Partial<Draft>) => setDraft(x => ({ ...x, ...d }));
  const shotLeft = !!shot && !draft.pictures.some(x => x.uri === shot);

  const send = async () => {
    const title = draft.title.trim(), body = draft.details.trim();
    if (!title && !draft.voice) return setNote(t("errNoTitle"));
    setNote(null);
    setBusy(true);
    Keyboard.dismiss();
    try {
      const { ref } = draft.voice
        // Nobody wrote anything: Crumb reads the type from the recording too.
        ? await crumb.submitVoice({ fileUri: draft.voice.uri, mime: draft.voice.mime, type: title || body ? draft.type : undefined, title, body, files: draft.pictures })
        : await crumb.submit({ type: draft.type, title, body: body || undefined, files: draft.pictures });
      await crumb.flush().catch(() => undefined);
      const now = await crumb.state(ref);
      if (now.is === "refused") { setNote(words.error(new CrumbError(now.code))); setBusy(false); return; }
      sent(t(now.is === "sent" ? "feedbackSent" : "savedOffline"));
    } catch (e) { setNote(words.error(e)); setBusy(false); }
  };

  // Record, let Crumb fill in the form, the customer checks and sends.
  const record = async () => {
    if (!recorder || mic !== "off") return;
    Keyboard.dismiss();
    setNote(null);
    try { if ((await recorder.start()) === false) return setNote(t("micDenied")); } catch { return setNote(t("errServer")); }
    started.current = Date.now();
    setNow(0);
    setMic("recording");
    const cancel = new AbortController();
    let done = false;
    const clear = () => { clearInterval(tick); clearTimeout(limit); app.remove(); finish.current = stopMic.current = () => undefined; };
    const stop = async () => {
      if (done) return;
      done = true;
      clearInterval(tick); clearTimeout(limit); app.remove();
      const ms = Math.min(Date.now() - started.current, MAX_VOICE_MS);
      let rec: { uri: string; mime?: string };
      try { rec = await recorder.stop(); } catch { clear(); setMic("off"); return setNote(t("errServer")); }
      if (cancel.signal.aborted) return;
      if (ms < 700) { clear(); return setMic("off"); }
      set({ voice: { ...rec, ms } });
      setMic("working");
      try {
        const d = await crumb.voiceDraft({ fileUri: rec.uri, mime: rec.mime, signal: cancel.signal });
        if (cancel.signal.aborted) return;
        setDraft(x => ({
          ...x, type: d.type ?? x.type,
          // What the customer already typed stays.
          title: x.title.trim() ? x.title : d.title,
          details: [x.details.trim(), d.body.trim()].filter(Boolean).join("\n\n"),
        }));
      } catch {
        if (cancel.signal.aborted) return;
        // The recording stays attached and can go as it is.
        setNote(t("voiceKept"));
      }
      clear();
      setMic("off");
    };
    const tick = setInterval(() => setNow(Date.now() - started.current), 250);
    const limit = setTimeout(() => void stop(), MAX_VOICE_MS);
    // Never record in the background.
    const app = AppState.addEventListener("change", x => { if (x === "background") void stop(); });
    finish.current = () => void stop();
    stopMic.current = () => {
      cancel.abort();
      if (!done) { done = true; void recorder.stop().catch(() => undefined); }
      clear();
      set({ voice: null });
      setMic("off");
    };
  };

  const photos = async () => {
    if (!pickImages) return;
    const got = await pickImages(MAX_FILES - draft.pictures.length).catch(() => []);
    setDraft(x => ({ ...x, pictures: [...x.pictures, ...got].slice(0, MAX_FILES) }));
  };
  const addShot = () => { if (shot) set({ pictures: [...draft.pictures, { uri: shot, mime: /\.png$/i.test(shot) ? "image/png" : "image/jpeg" }] }); };

  return (
    <View style={s.fill}>
      <ScrollView style={s.fill} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
        <Pressable disabled={!open} onPress={() => { Keyboard.dismiss(); setMenu("type"); }} accessibilityRole="button" accessibilityLabel={`${t("type")}: ${t(`type_${draft.type}`)}`}
          style={[s.chip, { backgroundColor: look.card }]}>
          <Text style={[s.strongSmall, { color: look.ink }]}>{t(`type_${draft.type}`)}</Text>
          <Icon name="down" color={look.muted} size={18} />
        </Pressable>
        <TextInput value={draft.title} onChangeText={title => { set({ title }); if (title && !draft.voice) setNote(null); }} editable={open} maxLength={300} placeholder={t("title")} accessibilityLabel={t("title")}
          placeholderTextColor={look.muted} selectionColor={look.fill} style={[s.title, { color: look.ink, borderColor: look.line }]} />
        <TextInput value={draft.details} onChangeText={details => set({ details })} editable={open} maxLength={20_000} multiline scrollEnabled={false} placeholder={t("details")}
          accessibilityLabel={t("details")} placeholderTextColor={look.muted} selectionColor={look.fill} style={[s.details, { color: look.ink }]} />
        <Attachments look={look} words={words} pictures={draft.pictures} voice={mic === "recording" ? null : draft.voice} open={open}
          remove={i => set({ pictures: draft.pictures.filter((_, n) => n !== i) })} removeVoice={() => { set({ voice: null }); setNote(null); }} />
        {note ? <Text accessibilityLiveRegion="polite" accessibilityRole="alert" style={[s.small, { color: look.alert, marginTop: 8 }]}>{note}</Text> : null}
      </ScrollView>
      <View style={s.bar}>
        {mic === "recording" ? (
          <>
            <View style={[s.dot, { width: 12, height: 12, borderRadius: 6, backgroundColor: look.alert, marginHorizontal: 10 }]} />
            <Text style={[s.strong, s.fill, { color: look.ink }]}>{clock(now)}</Text>
            <Main label={t("stop")} look={look} onPress={() => finish.current()} />
          </>
        ) : mic === "working" ? (
          <>
            <ActivityIndicator color={look.muted} style={{ marginHorizontal: 10 }} />
            <Text accessibilityLiveRegion="polite" style={[s.small, s.fill, { color: look.ink }]}>{t("voiceWorking")}</Text>
            <Pressable onPress={() => stopMic.current()} accessibilityRole="button" style={s.quiet}><Text style={[s.strong, { color: look.ink }]}>{t("cancel")}</Text></Pressable>
          </>
        ) : (
          <>
            {pickImages || shot ? (
              <Tool icon="photo" name={t("addPhoto")} look={look} disabled={!open || draft.pictures.length >= MAX_FILES || (!pickImages && !shotLeft)}
                onPress={() => { Keyboard.dismiss(); if (shotLeft && pickImages) setMenu("photo"); else if (shotLeft) addShot(); else void photos(); }} />
            ) : null}
            {recorder && voiceOn && !draft.voice ? <Tool icon="mic" name={t("voiceNote")} look={look} disabled={!open} onPress={() => void record()} /> : null}
            <View style={s.fill} />
            <Main label={t(busy ? "sending" : "send")} look={look} disabled={!open} onPress={() => void send()} />
          </>
        )}
      </View>
      {menu ? (
        <>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setMenu(null)} accessibilityElementsHidden importantForAccessibility="no" />
          <View style={[s.menu, { backgroundColor: look.ground, borderColor: look.line }, menu === "type" ? { top: 60 } : { bottom: 70 }]}>
            {menu === "type" ? (["bug", "idea", "question"] as const).map(x => (
              <Choice key={x} label={t(`type_${x}`)} on={x === draft.type} look={look} onPress={() => { setMenu(null); set({ type: x }); }} />
            )) : (
              <>
                <Choice label={t("thisScreen")} picture={shot!} look={look} onPress={() => { setMenu(null); addShot(); }} />
                <Choice label={t("photoLibrary")} look={look} onPress={() => { setMenu(null); void photos(); }} />
              </>
            )}
          </View>
        </>
      ) : null}
    </View>
  );
}

// A small menu of our own.
function Choice({ label, picture, on, look, onPress }: { label: string; picture?: string; on?: boolean; look: Look; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="menuitem" accessibilityState={{ selected: !!on }}
      style={({ pressed }) => [s.choice, { backgroundColor: on || pressed ? look.card : look.ground }]}>
      {picture ? <Image source={{ uri: picture }} style={[s.peek, { borderColor: look.line }]} /> : null}
      <Text style={[on ? s.strong : s.text, s.fill, { color: look.ink }]}>{label}</Text>
      {on ? <Icon name="check" color={look.ink} size={18} /> : null}
    </Pressable>
  );
}

function Attachments({ look, words, pictures, voice, open, remove, removeVoice }: Kit & {
  pictures: FileInput[]; voice?: Voice | null; open: boolean; remove: (i: number) => void; removeVoice?: () => void;
}) {
  const { t } = words;
  if (!pictures.length && !voice) return null;
  const cross = (name: string, onPress: () => void) => open ? (
    // A 44 pt target around a small cross on the corner.
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${t("remove")}: ${name}`} style={s.cross}>
      <View style={[s.crossDot, { backgroundColor: look.ink }]}><Icon name="close" color={look.ground} size={14} /></View>
    </Pressable>
  ) : null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.strip} keyboardShouldPersistTaps="handled">
      {voice ? (
        <View style={s.attached}>
          <View style={[s.voice, { backgroundColor: look.card }]}><Icon name="mic" color={look.ink} size={20} /><Text style={[s.strongSmall, { color: look.ink, marginLeft: 6 }]}>{clock(voice.ms)}</Text></View>
          {cross(t("voiceNote"), () => removeVoice?.())}
        </View>
      ) : null}
      {pictures.map((x, i) => (
        <View key={x.uri} style={s.attached}>
          <Image source={{ uri: x.uri }} accessibilityLabel={`${t("photoLibrary")} ${i + 1}`} style={[s.thumb, { backgroundColor: look.card, borderColor: look.line }]} />
          {cross(`${t("photoLibrary")} ${i + 1}`, () => remove(i))}
        </View>
      ))}
    </ScrollView>
  );
}

function Conversation({ crumb, look, words, pickImages, id, thread, problem, setProblem, answer, setAnswer, reload }: CrumbProviderProps & Kit & {
  id: string; thread: Thread | null; problem: string | null; setProblem: (p: string | null) => void;
  answer: { body: string; pictures: FileInput[] }; setAnswer: React.Dispatch<React.SetStateAction<{ body: string; pictures: FileInput[] }>>;
  reload: () => Promise<void>;
}) {
  const { t } = words;
  const [busy, setBusy] = useState(false);
  const list = useRef<ScrollView>(null);
  const count = useRef(0);

  if (!thread) {
    return <View style={s.fill}>{problem ? <Failure text={problem} again={t("tryAgain")} look={look} onPress={() => { setProblem(null); void reload(); }} />
      : <ActivityIndicator color={look.muted} style={{ marginTop: 48 }} />}</View>;
  }
  const send = async () => {
    if (!answer.body.trim() && !answer.pictures.length) return;
    setBusy(true);
    setProblem(null);
    try {
      await crumb.reply(id, answer.body, answer.pictures);
      setAnswer({ body: "", pictures: [] });
      await reload();
    } catch (e) { setProblem(words.error(e)); }
    setBusy(false);
  };
  const photos = async () => {
    const got = await pickImages!(MAX_FILES - answer.pictures.length).catch(() => []);
    setAnswer(a => ({ ...a, pictures: [...a.pictures, ...got].slice(0, MAX_FILES) }));
  };
  return (
    <>
      <ScrollView ref={list} style={s.fill} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (thread.messages.length !== count.current) list.current?.scrollToEnd({ animated: count.current > 0 });
          count.current = thread.messages.length;
        }}>
        <View style={[s.status, { backgroundColor: look.card }]}><Text style={[s.strongSmall, { color: look.ink }]}>{t(`status_${thread.status}`)}</Text></View>
        {thread.statusReason ? <Text style={[s.small, { color: look.muted, marginTop: 8 }]}>{thread.statusReason}</Text> : null}
        {thread.messages.length ? null : <Text style={[s.small, { color: look.muted, marginTop: 20 }]}>{t("noMessages")}</Text>}
        {thread.messages.map(m => <Bubble key={m.id} m={m} look={look} words={words} />)}
      </ScrollView>
      <View style={{ paddingHorizontal: 16 }}>
        <Attachments look={look} words={words} pictures={answer.pictures} open={!busy} remove={i => setAnswer(a => ({ ...a, pictures: a.pictures.filter((_, n) => n !== i) }))} />
        {problem ? <Text accessibilityLiveRegion="polite" accessibilityRole="alert" style={[s.small, { color: look.alert, marginTop: 4 }]}>{problem}</Text> : null}
      </View>
      <View style={[s.bar, { alignItems: "flex-end" }]}>
        {pickImages ? <Tool icon="photo" name={t("addPhoto")} look={look} disabled={busy || answer.pictures.length >= MAX_FILES} onPress={() => void photos()} /> : null}
        <TextInput value={answer.body} onChangeText={body => setAnswer(a => ({ ...a, body }))} editable={!busy} maxLength={20_000} multiline placeholder={t("replyHint")}
          accessibilityLabel={t("replyHint")} placeholderTextColor={look.muted} selectionColor={look.fill} style={[s.reply, { color: look.ink, backgroundColor: look.card }]} />
        <Pressable onPress={() => void send()} disabled={busy} accessibilityRole="button" accessibilityLabel={t("send")} style={[s.sendButton, { backgroundColor: look.fill }]}>
          {busy ? <ActivityIndicator color={look.onFill} /> : <Icon name="send" color={look.onFill} />}
        </Pressable>
      </View>
    </>
  );
}

function Bubble({ m, look, words }: Kit & { m: ThreadMessage }) {
  const team = m.fromTeam;
  return (
    <View style={[s.message, team ? { alignItems: "flex-start", marginRight: 40 } : { alignItems: "flex-end", marginLeft: 40 }]}>
      <Text style={[s.meta, { color: look.muted }]}>{team ? `${m.author} · ${ago(m.createdAt, words.tag)}` : ago(m.createdAt, words.tag)}</Text>
      {m.body.trim() ? (
        <View style={[s.bubble, { backgroundColor: team ? look.card : look.fill }]}><Text selectable style={[s.text, { color: team ? look.ink : look.onFill }]}>{m.body}</Text></View>
      ) : null}
      {m.files.map(f => (
        <Pressable key={f.id} accessibilityRole="link" accessibilityLabel={f.name} onPress={() => void Linking.openURL(f.url).catch(() => undefined)} style={{ marginTop: 6 }}>
          {f.mime.startsWith("image/") ? <Image source={{ uri: f.url }} style={[s.picture, { backgroundColor: look.card }]} /> : (
            <View style={[s.file, { backgroundColor: look.card }]}>
              <Icon name={f.mime.startsWith("audio/") ? "mic" : "file"} color={look.ink} size={20} />
              <Text numberOfLines={1} style={[s.strongSmall, { color: look.ink, marginLeft: 8 }]}>{f.mime.startsWith("audio/") ? words.t("voiceNote") : f.name}</Text>
            </View>
          )}
        </Pressable>
      ))}
    </View>
  );
}

// ── parts ───────────────────────────────────────────────────────────

function Icon({ name, color, size = 24 }: { name: IconName; color: string; size?: number }) {
  return <Image source={{ uri: ICONS[name] }} style={{ width: size, height: size, tintColor: color }} accessible={false} />;
}

function Tool({ icon, name, look, disabled, onPress }: { icon: IconName; name: string; look: Look; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={name}
      style={({ pressed }) => [s.tool, { opacity: disabled ? 0.4 : 1, backgroundColor: pressed ? look.card : "transparent" }]}>
      <Icon name={icon} color={look.ink} />
    </Pressable>
  );
}

function Main({ label, look, wide, disabled, onPress }: { label: string; look: Look; wide?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button"
      style={({ pressed }) => [s.main, { minHeight: wide ? 52 : 46, backgroundColor: look.fill, opacity: disabled ? 0.6 : pressed ? 0.85 : 1 }]}>
      <Text style={[s.strong, { color: look.onFill }]}>{label}</Text>
    </Pressable>
  );
}

function Failure({ text, again, look, onPress }: { text: string; again: string; look: Look; onPress: () => void }) {
  return (
    <View style={{ alignItems: "center", paddingTop: 48, paddingHorizontal: 24 }}>
      <Text style={[s.text, { color: look.muted, textAlign: "center" }]}>{text}</Text>
      <Pressable onPress={onPress} accessibilityRole="button" style={s.quiet}><Text style={[s.strong, { color: look.ink }]}>{again}</Text></Pressable>
    </View>
  );
}

function clock(ms: number): string {
  const x = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(x / 60)}:${String(x % 60).padStart(2, "0")}`;
}

function ago(iso: string, tag: string): string {
  const min = Math.max(0, (Date.now() - Date.parse(iso)) / 60_000);
  if (Number.isNaN(min)) return "";
  // Hermes, the usual engine, has no RelativeTimeFormat: show the time or the date there.
  if (typeof Intl !== "undefined" && "RelativeTimeFormat" in Intl) {
    const f = new Intl.RelativeTimeFormat(tag, { numeric: "auto" });
    if (min < 1) return f.format(0, "second");
    if (min < 60) return f.format(-Math.floor(min), "minute");
    if (min < 1440) return f.format(-Math.floor(min / 60), "hour");
    if (min < 43_200) return f.format(-Math.floor(min / 1440), "day");
  }
  const d = new Date(iso);
  return min < 1440 && d.getDate() === new Date().getDate()
    ? d.toLocaleTimeString(tag, { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString(tag, { day: "numeric", month: "short" });
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  page: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", minHeight: 56, paddingLeft: 4, paddingRight: 16 },
  heading: { flex: 1, fontSize: 18, fontWeight: "600", marginLeft: 4 },
  body: { paddingHorizontal: 16, paddingVertical: 8 },
  text: { fontSize: 16, lineHeight: 22 },
  small: { fontSize: 15, lineHeight: 20 },
  strong: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  strongSmall: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  empty: { textAlign: "center", marginTop: 72 },
  launcher: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", minHeight: 48, paddingHorizontal: 20, borderRadius: 24 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  banner: { borderWidth: 1, borderRadius: 14, padding: 16, marginBottom: 10 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 64, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 13, marginBottom: 10 },
  foot: { paddingHorizontal: 16, paddingVertical: 12 },
  chip: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", minHeight: 44, borderRadius: 12, paddingLeft: 14, paddingRight: 10, gap: 4 },
  title: { fontSize: 19, paddingVertical: 14, marginTop: 8, borderBottomWidth: 1 },
  details: { fontSize: 16, lineHeight: 22, minHeight: 130, paddingTop: 14, paddingBottom: 8, textAlignVertical: "top" },
  bar: { flexDirection: "row", alignItems: "center", paddingLeft: 8, paddingRight: 12, paddingVertical: 8 },
  tool: { width: 46, height: 46, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  main: { borderRadius: 14, paddingHorizontal: 22, alignItems: "center", justifyContent: "center" },
  quiet: { minHeight: 46, paddingHorizontal: 12, justifyContent: "center" },
  menu: {
    position: "absolute", left: 16, width: 230, borderRadius: 14, borderWidth: 1, padding: 6,
    shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 14, shadowOffset: { width: 0, height: 4 }, elevation: 8,
  },
  choice: { flexDirection: "row", alignItems: "center", minHeight: 50, paddingHorizontal: 12, borderRadius: 10 },
  peek: { width: 24, height: 40, borderRadius: 5, borderWidth: 1, marginRight: 12 },
  strip: { flexGrow: 0, marginTop: 4 },
  attached: { paddingTop: 14, paddingRight: 14 },
  thumb: { width: 72, height: 72, borderRadius: 12, borderWidth: 1 },
  voice: { flexDirection: "row", alignItems: "center", height: 72, borderRadius: 12, paddingHorizontal: 16 },
  cross: { position: "absolute", top: -8, right: -8, width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  crossDot: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  status: { alignSelf: "flex-start", borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5 },
  message: { marginTop: 16 },
  meta: { fontSize: 13, marginHorizontal: 4, marginBottom: 5 },
  bubble: { borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10 },
  picture: { width: 180, height: 180, borderRadius: 14 },
  file: { flexDirection: "row", alignItems: "center", minHeight: 44, borderRadius: 14, paddingHorizontal: 14 },
  reply: { flex: 1, fontSize: 16, lineHeight: 22, maxHeight: 120, minHeight: 46, borderRadius: 22, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, marginLeft: 4, marginRight: 8 },
  sendButton: { width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center" },
});
