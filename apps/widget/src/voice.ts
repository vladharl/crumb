// The microphone, for a voice note: start, seconds, stop. No UI here.

// Long enough for any one point; the server hears at most five minutes.
export const MAX_SECONDS = 120;

export type VoiceNote = { blob: Blob; name: string; seconds: number };
export type Recording = {
  seconds: () => number;
  // What was recorded, once the browser has written it out.
  stop: () => Promise<VoiceNote>;
  // Turns the microphone off and drops what it heard.
  cancel: () => void;
};

export function canRecord(): boolean {
  return typeof MediaRecorder === "function"
    && typeof navigator.mediaDevices?.getUserMedia === "function"
    && (document as Document & { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy?.allowsFeature("microphone") !== false;
}

const FORMATS = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"];

export async function startRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const off = () => stream.getTracks().forEach(t => t.stop());
  try {
    const mimeType = FORMATS.find(f => MediaRecorder.isTypeSupported?.(f));
    const rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
    const parts: Blob[] = [];
    rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
    const since = Date.now();
    const seconds = () => Math.min(MAX_SECONDS, Math.round((Date.now() - since) / 1000));
    // Unplugging the microphone, or taking the permission back, ends the
    // recorder by itself: listen from the start, so stop() can't wait forever.
    let length = 0;
    const ended = new Promise<void>(res => { rec.onstop = () => { length ||= seconds(); off(); res(); }; });
    rec.start();
    return {
      seconds,
      async stop() {
        length = seconds();
        if (rec.state !== "inactive") rec.stop();
        await ended;
        const type = (rec.mimeType || mimeType || "audio/webm").split(";")[0];
        const ext = type === "audio/mp4" ? "m4a" : type.split("/")[1];
        return { blob: new Blob(parts, { type }), name: `voice-note.${ext}`, seconds: length };
      },
      cancel() {
        rec.ondataavailable = null;
        if (rec.state !== "inactive") rec.stop();
        off();
      },
    };
  } catch (err) { off(); throw err; }
}

/** 7 -> "0:07" */
export const clock = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
