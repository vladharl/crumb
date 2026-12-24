#!/usr/bin/env python3
"""Speech to text for voice notes (CRUMB_TRANSCRIBE_URL), OpenAI-compatible.

Starts whisper.cpp for each recording and lets it exit, so the model takes no
memory between recordings. One recording at a time; the rest wait. Nothing is
kept: the files live in a temporary folder until the answer is out, and the log
has sizes and seconds, never words.

  STT_KEY=... python3 transcribe-server.py

  STT_KEY       required: the bearer token (CRUMB_TRANSCRIBE_KEY in Crumb)
  STT_DIR       folder with whisper-cli, model.bin and vad.bin (default: here)
  STT_HOST      default 127.0.0.1
  STT_PORT      default 8178
  STT_FFMPEG    default ffmpeg

Python's standard library, ffmpeg and whisper.cpp; nothing to install with pip.
"""
import hmac, json, os, re, shutil, subprocess, sys, tempfile, threading, time
from email.parser import BytesParser
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DIR = os.path.abspath(os.environ.get("STT_DIR") or os.path.dirname(os.path.abspath(__file__)))
KEY = os.environ.get("STT_KEY", "").strip()
FFMPEG = os.environ.get("STT_FFMPEG") or "ffmpeg"
MAX_BYTES = 11 * 1024 * 1024
MAX_SECONDS = 300  # what a recording is heard to, however long it is
MAX_WAITING = 8
CONVERT_S, HEAR_S = 20, 55

# The demuxer comes from this list, never from the file: left to guess, ffmpeg
# would also read playlists, which can point it at other files and addresses.
DEMUXER = {"webm": "matroska", "x-matroska": "matroska", "mp4": "mov", "m4a": "mov", "x-m4a": "mov", "aac": "aac",
           "ogg": "ogg", "opus": "ogg", "mpeg": "mp3", "mp3": "mp3", "wav": "wav", "x-wav": "wav", "wave": "wav", "vnd.wave": "wav"}

# What Whisper writes for a room with nobody talking.
NOISE = re.compile(r"^\W*(thank(s| you)( (very|so) much)?( for watching)?|you|bye|\[.*\]|\(.*\)|♪.*)\W*$", re.I)

line = threading.Lock()
waiting = threading.Semaphore(MAX_WAITING)


def quiet(cmd):
    """No network for the programs that read a stranger's file, where macOS can say so."""
    box = shutil.which("sandbox-exec")
    return [box, "-p", "(version 1)(allow default)(deny network*)", *cmd] if box else cmd


def short_of_memory():
    """macOS only: at "critical" (4) it starts to end programs, so don't load a model then."""
    try:
        r = subprocess.run(["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"], capture_output=True, text=True, timeout=2)
        return r.stdout.strip() == "4"
    except (OSError, subprocess.SubprocessError):
        return False


def hear(audio, kind):
    demuxer = DEMUXER.get(kind)
    if not demuxer:
        raise ValueError("unsupported_type")
    with tempfile.TemporaryDirectory(prefix="stt-") as tmp:
        src, wav, out = (os.path.join(tmp, n) for n in ("in", "a.wav", "out"))
        with open(src, "wb") as f:
            f.write(audio)
        r = subprocess.run(quiet([FFMPEG, "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", demuxer, "-i", src,
                                  "-map", "0:a:0", "-t", str(MAX_SECONDS), "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", wav]),
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=CONVERT_S)
        if r.returncode or not os.path.exists(wav):
            raise ValueError("unreadable_audio")
        seconds = (os.path.getsize(wav) - 44) / 32000
        if seconds < 0.5:
            return {"text": "", "language": None, "duration": seconds}
        # Timestamps stay on: with -nt, long recordings lose words at the cuts
        # between 30-second windows. The JSON keeps them out of the text.
        subprocess.run(quiet([os.path.join(DIR, "whisper-cli"), "-m", os.path.join(DIR, "model.bin"), "-f", wav, "-l", "auto",
                              "--vad", "--vad-model", os.path.join(DIR, "vad.bin"), "-np", "-oj", "-of", out]),
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=HEAR_S, check=True)
        with open(out + ".json", encoding="utf-8", errors="replace") as f:
            j = json.load(f)
        text = re.sub(r"\s+", " ", "".join(s.get("text", "") for s in j.get("transcription", []))).strip()
        if NOISE.match(text):
            text = ""
        return {"text": text, "language": (j.get("result") or {}).get("language"), "duration": round(seconds, 1)}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30

    def log_message(self, *_):
        pass

    def answer(self, status, body):
        raw = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(raw)))
        self.send_header("connection", "close")
        self.end_headers()
        self.wfile.write(raw)
        self.close_connection = True

    def do_GET(self):
        self.answer(*((200, {"ok": True}) if self.path == "/health" else (404, {"error": "not_found"})))

    def do_POST(self):
        if self.path != "/v1/audio/transcriptions":
            return self.answer(404, {"error": "not_found"})
        if not hmac.compare_digest(self.headers.get("authorization", "").encode(), f"Bearer {KEY}".encode()):
            return self.answer(401, {"error": "unauthorized"})
        try:
            n = int(self.headers.get("content-length", ""))
        except ValueError:
            return self.answer(411, {"error": "length_required"})
        if not 0 < n <= MAX_BYTES:
            return self.answer(413, {"error": "file_too_large"})
        head = f"content-type: {self.headers.get('content-type', '')}\r\n\r\n".encode()
        form = BytesParser(policy=HTTP).parsebytes(head + self.rfile.read(n))
        part = next((p for p in form.iter_parts() if p.get_param("name", header="content-disposition") == "file"), None) if form.is_multipart() else None
        if part is None:
            return self.answer(400, {"error": "missing_file"})
        if not waiting.acquire(blocking=False):
            return self.answer(503, {"error": "busy"})
        began = time.time()
        try:
            with line:
                if short_of_memory():
                    status, out = 503, {"error": "short_of_memory"}
                else:
                    status, out = 200, hear(part.get_payload(decode=True) or b"", part.get_content_subtype())
        except ValueError as e:
            status, out = 415, {"error": str(e)}
        except Exception as e:  # a crash or a timeout in one of the two programs
            status, out = 500, {"error": type(e).__name__}
        finally:
            waiting.release()
        print(f"{time.strftime('%F %T')} {status} {n // 1024} KB, {out.get('duration', 0)} s of audio, took {time.time() - began:.1f} s {out.get('error', '')}", flush=True)
        self.answer(status, out)


if __name__ == "__main__":
    if len(KEY) < 16:
        sys.exit("Set STT_KEY (16 characters or more).")
    missing = [f for f in ("whisper-cli", "model.bin", "vad.bin") if not os.path.exists(os.path.join(DIR, f))]
    if missing or not shutil.which(FFMPEG):
        sys.exit(f"Missing: {', '.join(missing) or FFMPEG}")
    host, port = os.environ.get("STT_HOST") or "127.0.0.1", int(os.environ.get("STT_PORT") or 8178)
    print(f"listening on {host}:{port}", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()
