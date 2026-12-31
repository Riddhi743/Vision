"""Video editing agent: turns a spoken request into edits on an uploaded video.

The model never writes an FFmpeg command. It picks steps from a fixed list
(trim, cut, speed, captions, ...) and this file turns each step into the
command, so a request can only do what the list allows.

Every step writes a new file, so "undo" just goes back to the file before.
Files live in video_work/<session id>/ and are served from there.
"""
import json
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

import imageio_ffmpeg

from core.llm import ask_llm
from core import speech

WORK = Path(__file__).parent.parent / "video_work"
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
ALLOWED_EXT = (".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v")
MAX_BYTES = 500 * 1024 * 1024
MAX_SECONDS = 20 * 60               # longest video accepted
STEP_TIMEOUT = 15 * 60              # one FFmpeg run
KEEP_HOURS = 24                     # work folders older than this are removed at start-up
# Edits are working copies that get re-encoded again by the next edit, so they favour speed:
# "superfast" is about a fifth quicker than "veryfast" here for slightly larger files.
# The quickest setting the encoder has. Measured on a 204-second 1080p screen recording,
# adding text took 31 s at "superfast" and 21 s at this, with a smaller file.
VIDEO = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "21", "-pix_fmt", "yuv420p"]
# Used instead when the graphics card can encode (see _upload_encode): the processor is
# then left free for reading the video and drawing on it.
VIDEO_GPU = ["-c:v", "h264_nvenc", "-preset", "p3", "-rc", "vbr", "-cq", "23", "-b:v", "0", "-pix_fmt", "yuv420p"]
SOUND = ["-c:a", "aac", "-b:a", "160k"]
WEB = ["-movflags", "+faststart"]
ENCODE = [*VIDEO, *SOUND, *WEB]
# Uploads that have to be re-encoded use these: quicker settings than the edits use, and the
# graphics card when it has an encoder (see _upload_encode).
UPLOAD_CPU = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-pix_fmt", "yuv420p"]
UPLOAD_GPU = ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "22", "-b:v", "0", "-pix_fmt", "yuv420p"]
UPLOAD_SOUND = ["-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"]
_gpu = None                         # None until tried; then whether h264_nvenc works here
RATIOS = {"9:16": 9 / 16, "1:1": 1.0, "16:9": 16 / 9, "4:5": 4 / 5, "4:3": 4 / 3}
QUALITY = {"small": "30", "medium": "26", "high": "22"}
CAPTION_FONT = "Nirmala UI"         # on every Windows PC; covers Latin and Indian scripts
# Fonts that can be asked for by name; all ship with Windows. Other scripts fall back to a
# font that has the letters.
FONTS = {name.lower(): name for name in (
    "Nirmala UI", "Arial", "Arial Black", "Impact", "Georgia", "Times New Roman", "Courier New",
    "Comic Sans MS", "Segoe UI", "Segoe Script", "Verdana", "Tahoma", "Trebuchet MS",
    "Bahnschrift", "Consolas", "Calibri", "Cambria", "Candara", "Mangal")}
COLOURS = {"white": "FFFFFF", "black": "000000", "yellow": "FFE600", "red": "FF3B30", "green": "34C759",
           "blue": "2A8CFF", "cyan": "32D4FF", "orange": "FF9500", "pink": "FF5CA8", "purple": "A56BFF",
           "gold": "FFB020", "grey": "B8B8B8", "gray": "B8B8B8"}
SIZES = {"small": 0.7, "medium": 1.0, "normal": 1.0, "large": 1.45, "big": 1.45, "huge": 2.0}
# Steps that are only a filter on the picture or the sound. Several of these in one request
# are rendered together in a single pass instead of one pass each.
CHAINED = {"trim", "speed", "mute", "volume", "aspect", "resize", "rotate", "flip", "text",
           "captions", "fade", "grayscale"}


class Busy(Exception):
    """This session is already working on an edit."""


class Stopped(Exception):
    """The user cancelled the edit."""


SYSTEM = """You plan edits for a video editor that is controlled by voice. You are given facts
about the current video and a request. Reply with ONE JSON object in one of two forms.

A. When the request is clear:
{"say": "one short sentence, spoken to the user, about what was done", "steps": [ ... ]}

B. When you would have to guess:
{"question": "one short question"}

Steps, applied in order. All times are seconds from the start of the video as it is NOW.
  {"op": "trim", "start": 0, "end": 12.5}        keep only this part; "end": null means to the end
  {"op": "cut", "start": 5, "end": 9}            remove this part and close the gap
  {"op": "speed", "factor": 2}                   2 is twice as fast, 0.5 is half speed (0.25 to 4)
  {"op": "mute"}
  {"op": "volume", "factor": 1.5}                1 is unchanged (0.1 to 4)
  {"op": "aspect", "ratio": "9:16", "mode": "crop"}   ratio: 9:16, 1:1, 16:9, 4:5, 4:3. mode: "crop" cuts the sides, "pad" adds black bars
  {"op": "resize", "height": 720}                240 to 2160
  {"op": "rotate", "degrees": 90}                90, 180 or 270, clockwise
  {"op": "flip", "direction": "horizontal"}      or "vertical"
  {"op": "text", "text": "Hello", "position": "bottom", "start": 0, "end": null}   position: top, middle, bottom. "end": null means to the end
     text and captions also take optional style: "font" (Arial, Impact, Georgia, Times New Roman, Courier New,
     Comic Sans MS, Segoe UI, Verdana, Bahnschrift, Consolas...), "size" (small, medium, large, huge) and
     "color" (white, yellow, red, green, blue, cyan, orange, pink, purple, gold, black, or #rrggbb)
  {"op": "captions", "language": null, "translate": false}   writes what is spoken onto the video. language: a two-letter code if the user named one, else null. translate: true for English captions of non-English speech
  {"op": "fade", "in": 1, "out": 1}              seconds of fade from black at the start and to black at the end; 0 for none
  {"op": "grayscale"}
  {"op": "join"}                                 adds the extra uploaded clips to the end, in upload order
  {"op": "compress", "quality": "medium"}        small, medium or high
  {"op": "export", "format": "gif"}              a separate file to download: gif, mp3 (sound only), webm or mp4
  {"op": "undo"}                                 takes back the last edit
  {"op": "reset"}                                back to the video as uploaded

Rules
- Work times out from the request and the video's length: "the first ten seconds" is 0 to 10,
  "the last five seconds" ends at the length, "1:30" is 90.
- Reels, Shorts, TikTok and Instagram stories mean 9:16. Instagram post means 1:1 unless they say otherwise.
- Ask instead of assuming. If a needed detail is missing, use form B: "cut the boring part"
  (which seconds?), "add text" (what text?), "make it shorter" (how long, or which part?),
  "make it better" (in what way?). Do not ask about things the request already says, and do
  not ask when a sensible default is obvious (text goes at the bottom, a fade is one second).
- "join" needs extra clips. If there are none, use form B and ask them to upload the other clip.
- Captions need sound. If the video has no audio, say so with form B.
- If the request is not about editing this video, use form B and say what you can do.
- Text and captions are drawn into the picture. To change ones added earlier (the words, font,
  size, colour or position), and they were the LAST edit, give {"op": "undo"} first and then the
  step again with the new settings, copying every other field (text, position, start, end,
  language, translate and any style) from the step as it was first given. If other
  edits came after them, use form B and say they must undo back to it first.
- Use the fewest steps that do what was asked. Never add an edit that was not asked for."""


def new_session() -> dict:
    return {"dir": None, "versions": [], "extras": [], "exports": [], "history": [],
            "busy": threading.Lock(), "stop": False, "proc": None, "heard": {}}


def clean_old() -> None:
    """Remove work folders left by earlier runs of the backend."""
    if not WORK.exists():
        return
    limit = time.time() - KEEP_HOURS * 3600
    for folder in WORK.iterdir():
        if folder.is_dir() and folder.stat().st_mtime < limit:
            shutil.rmtree(folder, ignore_errors=True)


def discard(session: dict) -> None:
    if session.get("dir"):
        shutil.rmtree(session["dir"], ignore_errors=True)


# ---------------------------------------------------------------------------
# Running FFmpeg
# ---------------------------------------------------------------------------

def _follow(proc, live, stage: str, total: float) -> None:
    """Read FFmpeg's progress lines and pass on how far through the video it is."""
    for raw in proc.stdout:
        line = raw.decode("ascii", "replace").strip()
        if line.startswith("out_time_us=") and line[12:].lstrip("-").isdigit():
            live.at(stage, min(99, int(line[12:]) / 1e6 / total * 100))


def _run(session: dict, args: list, cwd: Path | None = None, total: float | None = None) -> None:
    """`total` is how long the result will be, in seconds: with it, and someone watching,
    the progress of the job is reported as it runs."""
    if session["stop"]:
        raise Stopped()
    live = session.get("live")
    watch = bool(live and total and total > 0)
    proc = subprocess.Popen([FFMPEG, "-hide_banner", "-loglevel", "error", "-y",
                             *(["-progress", "pipe:1", "-nostats"] if watch else []), *map(str, args)],
                            cwd=cwd, stdout=subprocess.PIPE if watch else subprocess.DEVNULL,
                            stderr=subprocess.PIPE,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    session["proc"] = proc
    try:
        if watch:
            # communicate() would read the progress lines itself, so each pipe gets a reader
            errors = []
            readers = [threading.Thread(target=_follow, args=(proc, live, live.stage, total), daemon=True),
                       threading.Thread(target=lambda: errors.append(proc.stderr.read()), daemon=True)]
            for reader in readers:
                reader.start()
            proc.wait(timeout=STEP_TIMEOUT)
            for reader in readers:
                reader.join(timeout=5)
            err = b"".join(errors)
        else:
            _, err = proc.communicate(timeout=STEP_TIMEOUT)
    except subprocess.TimeoutExpired:
        proc.kill()
        raise ValueError("That edit took too long and was stopped. Try a shorter video.")
    finally:
        session["proc"] = None
    if session["stop"]:
        raise Stopped()
    if proc.returncode != 0:
        last = (err.decode("utf-8", "replace").strip().splitlines() or ["unknown error"])[-1]
        raise ValueError(f"The video tool could not do that ({last[:200]}).")


def stop(session: dict) -> None:
    session["stop"] = True
    proc = session.get("proc")
    if proc:
        try:
            proc.kill()
        except OSError:
            pass


def probe(path: Path) -> dict:
    """Length, size and whether there is sound, read from FFmpeg's description of the file."""
    out = subprocess.run([FFMPEG, "-hide_banner", "-i", str(path)], capture_output=True,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    text = out.stderr.decode("utf-8", "replace")
    length = re.search(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)", text)
    video = re.search(r"Stream #.*Video:.*?(\d{2,5})x(\d{2,5})", text)
    rate = re.search(r"(\d+(?:\.\d+)?) fps", text)
    if not video:
        raise ValueError("That file has no video in it.")
    seconds = (int(length[1]) * 3600 + int(length[2]) * 60 + float(length[3])) if length else 0.0
    return {"seconds": round(seconds, 2), "width": int(video[1]), "height": int(video[2]),
            "fps": round(float(rate[1]), 2) if rate else 30.0,
            "audio": bool(re.search(r"Stream #.*Audio:", text))}


def _ready_as_is(path: Path) -> str:
    """How much of an upload is already in the form everything else here works with:
    "all" when it only needs repacking (H.264 video in the usual pixel format, even width
    and height, upright, and AAC sound or none), "picture" when the picture is fine and
    only the sound has to be converted, and "" when the picture has to be re-encoded."""
    out = subprocess.run([FFMPEG, "-hide_banner", "-i", str(path)], capture_output=True,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    text = out.stderr.decode("utf-8", "replace")
    videos = re.findall(r"Stream #.*Video: (.*)", text)
    if len(videos) != 1:
        return ""
    line = videos[0]
    size = re.search(r"(\d{2,5})x(\d{2,5})", line)
    if not line.startswith("h264") or not re.search(r"\byuvj?420p\b", line) or not size:
        return ""
    if int(size[1]) % 2 or int(size[2]) % 2:
        return ""
    # a phone video filmed upright is stored sideways with a note to turn it
    turned = re.search(r"rotation of (-?\d+(?:\.\d+)?) degrees|rotate\s*:\s*(-?\d+)", text)
    if turned and abs(float(turned[1] or turned[2])) % 360 > 0.5:
        return ""
    sounds = re.findall(r"Stream #.*Audio: (\w+)", text)
    return "all" if len(sounds) <= 1 and all(kind == "aac" for kind in sounds) else "picture"


def _upload_encode() -> list:
    """Encoder settings for an upload that must be re-encoded. Tries the graphics card's
    encoder once, with a one-second test; after that the answer is remembered."""
    global _gpu
    if _gpu is None:
        try:
            test = subprocess.run(
                [FFMPEG, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                 "testsrc2=size=640x360:rate=30", "-t", "1", *UPLOAD_GPU, "-f", "null", "-"],
                capture_output=True, timeout=20, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            _gpu = test.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            _gpu = False
    return UPLOAD_GPU if _gpu else UPLOAD_CPU


def _clock(seconds: float) -> str:
    seconds = max(0, float(seconds))
    return f"{int(seconds // 60)}:{seconds % 60:04.1f}".replace(".0", "")


def _even(n: float) -> int:
    return max(2, int(n) // 2 * 2)


# ---------------------------------------------------------------------------
# Uploads
# ---------------------------------------------------------------------------

def add_clip(session: dict, session_id: str, filename: str, source, live=None) -> dict:
    """Save an uploaded video. The first becomes the video being edited; later ones wait
    to be joined on. `source` is a file object."""
    ext = Path(filename or "").suffix.lower()
    if ext not in ALLOWED_EXT:
        raise ValueError(f"Upload a video file ({', '.join(e[1:] for e in ALLOWED_EXT)}).")
    if not session["busy"].acquire(blocking=False):
        raise Busy("Wait for the current edit to finish first.")
    try:
        session["stop"] = False
        session["live"] = live
        if live:
            live.at("Saving the video")
        folder = WORK / session_id
        folder.mkdir(parents=True, exist_ok=True)
        session["dir"] = folder
        session["made"] = number = session.get("made", 0) + 1
        raw = folder / f"upload{number}{ext}"
        size = 0
        with open(raw, "wb") as f:
            while chunk := source.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_BYTES:
                    f.close()
                    raw.unlink(missing_ok=True)
                    raise ValueError(f"That video is too large. The limit is {MAX_BYTES // 1024 // 1024} MB.")
                f.write(chunk)
        try:
            facts = probe(raw)
            if facts["seconds"] > MAX_SECONDS:
                raise ValueError(f"That video is too long. The limit is {MAX_SECONDS // 60} minutes.")
            # One known format from here on: it plays in the browser, phone videos are turned
            # the right way up, and every later step can rely on it.
            clean = folder / f"clip{number}.mp4"
            done = False
            ready = _ready_as_is(raw)
            if ready:
                # The picture is already in that format: repack it untouched, which takes a
                # second or two however long the video is. Sound in another format is
                # converted on the way, which is quick too.
                if live:
                    live.at("Getting the video ready" if ready == "all" else "Converting the sound")
                sound = ["-c:a", "copy"] if ready == "all" else ["-c:a", "aac", "-b:a", "160k"]
                try:
                    _run(session, ["-i", raw, "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy", *sound,
                                   "-movflags", "+faststart", clean], total=facts["seconds"])
                    done = probe(clean)["seconds"] > 0
                except ValueError:
                    clean.unlink(missing_ok=True)
            if not done:
                global _gpu
                scale = ["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]
                if live:
                    live.at("Converting the video so it can be edited", 0)
                try:
                    _run(session, ["-i", raw, *scale, *_upload_encode(), *UPLOAD_SOUND, clean], total=facts["seconds"])
                except ValueError:
                    if not _gpu:
                        raise
                    # the graphics card refused this one (busy, or a size it cannot take)
                    _gpu = False
                    clean.unlink(missing_ok=True)
                    _run(session, ["-i", raw, *scale, *UPLOAD_CPU, *UPLOAD_SOUND, clean], total=facts["seconds"])
        finally:
            raw.unlink(missing_ok=True)
        name = Path(filename).name
        if session["versions"]:
            session["extras"].append({"file": clean, "name": name})
        else:
            session["versions"].append({"file": clean, "label": f"Uploaded {name}"})
        return state(session, session_id)
    finally:
        session["live"] = None
        session["busy"].release()


def state(session: dict, session_id: str) -> dict:
    """What the browser shows: the current video, extra clips, downloads and what was done."""
    def link(path: Path) -> str:
        return f"/api/video/file/{session_id}/{path.name}"

    video = None
    if session["versions"]:
        current = session["versions"][-1]["file"]
        video = {**probe(current), "url": link(current), "name": current.name,
                 "bytes": current.stat().st_size}
    return {
        "session_id": session_id,
        "video": video,
        "extras": [clip["name"] for clip in session["extras"]],
        "exports": [{"url": link(e["file"]), "name": e["file"].name, "kind": e["kind"]} for e in session["exports"]],
        "edits": [label for v in session["versions"][1:] for label in v.get("labels", [v["label"]])],
        "can_undo": len(session["versions"]) > 1,
    }


# ---------------------------------------------------------------------------
# The steps
# ---------------------------------------------------------------------------

def _num(step: dict, key: str, low: float, high: float, default=None) -> float:
    value = step.get(key, default)
    if value is None:
        raise ValueError(f"The {step.get('op')} step is missing its {key}.")
    try:
        return min(high, max(low, float(value)))
    except (TypeError, ValueError):
        raise ValueError(f"The {step.get('op')} step has a {key} that is not a number.")


def _ass_time(seconds: float) -> str:
    seconds = max(0, seconds)
    return f"{int(seconds // 3600)}:{int(seconds % 3600 // 60):02d}:{seconds % 60:05.2f}"


def _style(step: dict) -> tuple:
    """The font, size multiplier and colour asked for in a text or captions step, and a few
    words describing any that differ from the usual look."""
    said = []
    asked = re.sub(r"[^\w \-]", "", str(step.get("font") or "")).strip()
    font = FONTS.get(asked.lower(), asked) or CAPTION_FONT
    if asked:
        said.append(font)
    size = step.get("size")
    if isinstance(size, (int, float)) and not isinstance(size, bool):
        scale = min(3.0, max(0.4, float(size)))
    else:
        scale = SIZES.get(str(size or "").lower(), 1.0)
    if scale != 1.0:
        said.append(str(size))
    colour = str(step.get("color") or step.get("colour") or "").strip().lower()
    rgb = COLOURS.get(colour) or (colour[1:].upper() if re.fullmatch(r"#[0-9a-f]{6}", colour) else None)
    if rgb:
        said.append(colour)
    return font, scale, rgb or "FFFFFF", ", ".join(said)


def _write_ass(path: Path, facts: dict, lines: list, position: str = "bottom", step: dict | None = None) -> str:
    """A subtitle file for the given (start, end, text) lines. Subtitles are used for all
    writing on the video, because they shape Hindi and other scripts correctly. Returns a
    few words about the style when it is not the usual one."""
    align = {"top": 8, "middle": 5, "bottom": 2}.get(position, 2)
    font, scale, rgb, said = _style(step or {})
    size = max(14, round(min(facts["height"], facts["width"] * 1.4) * 0.055 * scale))
    ink = f"&H00{rgb[4:6]}{rgb[2:4]}{rgb[0:2]}"          # subtitles write colours blue-green-red
    edge = "&H00FFFFFF" if rgb == "000000" else "&H00000000"
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {facts["width"]}
PlayResY: {facts["height"]}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{font},{size},{ink},{ink},{edge},&H90000000,-1,0,0,0,100,100,0,0,1,{max(2, size // 12)},1,{align},{size},{size},{round(size * 1.3)},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    body = ""
    for start, end, text in lines:
        text = re.sub(r"[{}\\]", "", str(text)).replace("\n", r"\N")
        body += f"Dialogue: 0,{_ass_time(start)},{_ass_time(end)},Default,,0,0,0,,{text}\n"
    path.write_text(head + body, encoding="utf-8-sig")
    return said


def _new_pass(source: Path) -> dict:
    """One render: the filters gathered so far, and what the video will be once they have run
    (so a later step in the same pass can be worked out without rendering first)."""
    return {"source": source, "facts": dict(probe(source)), "seek": [], "start": 0.0,
            "vf": [], "af": [], "mute": False, "labels": [], "steps": [], "redone": 0}


def _plan(session: dict, step: dict, p: dict) -> str:
    """Add one filter step to the pass `p`. Nothing is rendered here. Returns what the step
    does, in plain words."""
    op = step.get("op")
    facts = p["facts"]
    length = facts["seconds"]
    folder = session["dir"]
    sound = facts["audio"] and not p["mute"]

    if op == "trim":                    # always the first step of its pass (see handle)
        start = _num(step, "start", 0, length, 0)
        end = _num(step, "end", 0, length, length) if step.get("end") is not None else length
        if end - start < 0.2:
            raise ValueError("That would leave almost nothing. Give me a longer part to keep.")
        # Before the input, so FFmpeg jumps straight there instead of decoding up to it.
        p["seek"] = ["-ss", f"{start:.3f}", "-to", f"{end:.3f}"]
        p["start"] = start
        facts["seconds"] = end - start
        return f"Kept {_clock(start)} to {_clock(end)}"

    if op == "speed":
        factor = _num(step, "factor", 0.25, 4)
        tempo, left = [], factor
        while left < 0.5:               # one tempo filter goes no lower than half speed
            tempo.append("atempo=0.5")
            left /= 0.5
        while left > 2:
            tempo.append("atempo=2.0")
            left /= 2
        tempo.append(f"atempo={left:.4f}")
        p["vf"].append(f"setpts=PTS/{factor}")
        if sound:
            p["af"].append(",".join(tempo))
        facts["seconds"] = length / factor
        return f"Speed set to {factor:g}x"

    if op == "mute":
        p["mute"] = True
        p["af"] = []
        return "Sound removed"

    if op == "volume":
        if not sound:
            raise ValueError("This video has no sound to change.")
        factor = _num(step, "factor", 0.1, 4)
        p["af"].append(f"volume={factor}")
        return f"Volume set to {round(factor * 100)}%"

    if op == "aspect":
        ratio = str(step.get("ratio", ""))
        if ratio not in RATIOS:
            raise ValueError(f"I can make it {', '.join(RATIOS)}.")
        want, w, h = RATIOS[ratio], facts["width"], facts["height"]
        if step.get("mode") == "pad":
            out_w, out_h = (w, _even(w / want)) if w / h > want else (_even(h * want), h)
            out_w = _even(out_w)
            vf = f"pad={out_w}:{out_h}:(ow-iw)/2:(oh-ih)/2:black"
        else:
            out_w, out_h = (_even(h * want), h) if w / h > want else (w, _even(w / want))
            vf = f"crop={out_w}:{out_h}"
        p["vf"].append(f"{vf},setsar=1")
        facts["width"], facts["height"] = out_w, out_h
        return f"Shape changed to {ratio}"

    if op == "resize":
        height = _even(_num(step, "height", 240, 2160))
        p["vf"].append(f"scale=-2:{height}")
        facts["width"], facts["height"] = _even(round(facts["width"] * height / facts["height"])), height
        return f"Resized to {height}p"

    if op == "rotate":
        degrees = int(_num(step, "degrees", 0, 360)) % 360
        turn = {90: "transpose=1", 180: "transpose=1,transpose=1", 270: "transpose=2"}.get(degrees)
        if not turn:
            raise ValueError("I can turn it by 90, 180 or 270 degrees.")
        p["vf"].append(turn)
        if degrees != 180:
            facts["width"], facts["height"] = facts["height"], facts["width"]
        return f"Turned {degrees} degrees"

    if op == "flip":
        sideways = step.get("direction") != "vertical"
        p["vf"].append("hflip" if sideways else "vflip")
        return "Flipped left to right" if sideways else "Flipped top to bottom"

    if op == "text":
        text = str(step.get("text") or "").strip()
        if not text:
            raise ValueError("Tell me the text to put on the video.")
        start = _num(step, "start", 0, length, 0)
        end = _num(step, "end", 0, length, length) if step.get("end") is not None else length
        session["made"] = session.get("made", 0) + 1
        name = f"text{session['made']}.ass"
        look = _write_ass(folder / name, facts, [(start, end, text)], str(step.get("position", "bottom")), step)
        p["vf"].append(f"ass={name}")
        return f"Added the text “{text[:40]}”" + (f" in {look}" if look else "")

    if op == "captions":
        if not sound:
            raise ValueError("This video has no sound, so there is nothing to caption.")
        language = str(step.get("language"))[:2] if step.get("language") else None
        translate = bool(step.get("translate"))
        # Listening is the slow part. What was heard is kept, so asking again for the same
        # captions in another font, size or colour does not listen a second time.
        key = (str(p["source"]), tuple(p["seek"]), tuple(p["af"]), language, translate)
        if key not in session["heard"]:
            wav = folder / "speech.wav"
            sound_so_far = ["-af", ",".join(p["af"])] if p["af"] else []
            _run(session, [*p["seek"], "-i", p["source"], "-vn", *sound_so_far, "-ac", "1", "-ar", "16000", wav])
            try:
                session["heard"][key] = speech.captions(str(wav), language, translate)
            finally:
                wav.unlink(missing_ok=True)
        lines, spoken = session["heard"][key]
        if not lines:
            raise ValueError("I could not hear any speech in this video.")
        session["made"] = session.get("made", 0) + 1
        name = f"captions{session['made']}.ass"
        look = _write_ass(folder / name, facts, lines, str(step.get("position", "bottom")), step)
        p["vf"].append(f"ass={name}")
        tongue = speech.NAMES.get(spoken, spoken)
        return (f"Added {len(lines)} caption lines ({'English, from ' + tongue if translate and spoken != 'en' else tongue})"
                + (f" in {look}" if look else ""))

    if op == "fade":
        fade_in = _num(step, "in", 0, length / 2, 0)
        fade_out = _num(step, "out", 0, length / 2, 0)
        if not fade_in and not fade_out:
            raise ValueError("Tell me whether to fade in, fade out, or both.")
        vf, af = [], []
        if fade_in:
            vf.append(f"fade=t=in:st=0:d={fade_in}")
            af.append(f"afade=t=in:st=0:d={fade_in}")
        if fade_out:
            vf.append(f"fade=t=out:st={length - fade_out:.3f}:d={fade_out}")
            af.append(f"afade=t=out:st={length - fade_out:.3f}:d={fade_out}")
        p["vf"].append(",".join(vf))
        if sound:
            p["af"].append(",".join(af))
        return "Added a fade " + " and ".join(w for w, on in (("in", fade_in), ("out", fade_out)) if on)

    if op == "grayscale":
        p["vf"].append("hue=s=0")
        return "Made black and white"

    raise ValueError(f"I do not know how to do “{op}”.")


def _render(session: dict, p: dict, target: Path) -> None:
    """Run everything gathered in the pass `p` as one FFmpeg job. Whatever the steps did not
    touch is copied as it is: the picture when only the sound changed, and the sound when
    only the picture changed."""
    source = p["source"]
    had_sound = probe(source)["audio"]
    # Jumping in part-way lands on the nearest earlier whole frame, so the picture has to be
    # re-encoded to start exactly on time. From the very start it can simply be copied.
    exact = p["start"] > 0.01
    if p["mute"] or not had_sound:
        sound = ["-an"]
    elif p["af"]:
        sound = ["-af", ",".join(p["af"]), *SOUND]
    elif exact:
        sound = SOUND
    else:
        sound = ["-c:a", "copy"]
    if session.get("live"):
        session["live"].at("Rendering: " + ", then ".join(p["labels"])[:160], 0)

    def go(video):
        if p["vf"]:
            picture = ["-vf", ",".join(p["vf"]), *video]
        elif exact:
            picture = video
        else:
            picture = ["-c:v", "copy"]
        _run(session, [*p["seek"], "-i", source, *picture, *sound, *WEB, target], cwd=session["dir"],
             total=p["facts"].get("seconds"))

    global _gpu
    if (p["vf"] or exact) and _upload_encode() is UPLOAD_GPU:
        try:
            return go(VIDEO_GPU)
        except ValueError:
            _gpu = False                # the card would not take it: use the processor from now on
    go(VIDEO)


def _apply(session: dict, step: dict, source: Path, target: Path) -> str:
    """The steps that need a job of their own: cutting a piece out, joining clips and
    compressing. Returns what was done, in plain words."""
    op = step.get("op")
    facts = probe(source)
    length = facts["seconds"]
    sound = facts["audio"]

    if op == "cut":
        start = _num(step, "start", 0, length)
        end = _num(step, "end", 0, length, length) if step.get("end") is not None else length
        if end <= start:
            raise ValueError("The part to remove ends before it starts.")
        if length - (end - start) < 0.2:
            raise ValueError("That would remove the whole video.")
        keep = f"not(between(t,{start},{end}))"
        graph = f"[0:v]select='{keep}',setpts=N/FRAME_RATE/TB[v]"
        maps = ["-map", "[v]"]
        if sound:
            graph += f";[0:a]aselect='{keep}',asetpts=N/SR/TB[a]"
            maps += ["-map", "[a]"]
        _run(session, ["-i", source, "-filter_complex", graph, *maps, *ENCODE, target])
        return f"Removed {_clock(start)} to {_clock(end)}"

    if op == "join":
        if not session["extras"]:
            raise ValueError("Upload the other clip first, then ask me to join them.")
        clips = [source, *[clip["file"] for clip in session["extras"]]]
        w, h, fps = facts["width"], facts["height"], min(60, facts["fps"])
        args, graph, pads, silent = [], "", "", len(clips)
        for clip in clips:
            args += ["-i", clip]
        for i, clip in enumerate(clips):
            info = probe(clip)
            graph += (f"[{i}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,"
                      f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps}[v{i}];")
            if info["audio"]:
                graph += f"[{i}:a]aresample=44100,aformat=channel_layouts=stereo[a{i}];"
            else:                       # a clip with no sound gets silence of its own length
                args += ["-f", "lavfi", "-t", info["seconds"], "-i", "anullsrc=r=44100:cl=stereo"]
                graph += f"[{silent}:a]anull[a{i}];"
                silent += 1
            pads += f"[v{i}][a{i}]"
        graph += f"{pads}concat=n={len(clips)}:v=1:a=1[v][a]"
        _run(session, [*args, "-filter_complex", graph, "-map", "[v]", "-map", "[a]", *ENCODE, target])
        joined = len(session["extras"])
        session["extras"] = []
        return f"Joined {joined} more {'clip' if joined == 1 else 'clips'} onto the end"

    if op == "compress":
        quality = str(step.get("quality", "medium"))
        crf = QUALITY.get(quality, QUALITY["medium"])
        _run(session, ["-i", source, "-c:v", "libx264", "-preset", "medium", "-crf", crf,
                       "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", target])
        before, after = source.stat().st_size, target.stat().st_size
        return f"Compressed from {before / 1e6:.1f} MB to {after / 1e6:.1f} MB"

    raise ValueError(f"I do not know how to do “{op}”.")


def _export(session: dict, step: dict, source: Path, number: int) -> str:
    """A separate file to download. The video being edited stays as it is."""
    kind = str(step.get("format", "mp4")).lower()
    folder = session["dir"]
    facts = probe(source)
    if kind == "gif":
        out = folder / f"export{number}.gif"
        look = f"fps=12,scale={min(480, facts['width'])}:-2:flags=lanczos"
        _run(session, ["-i", source, "-t", "30", "-filter_complex",
                       f"[0:v]{look},split[a][b];[a]palettegen[p];[b][p]paletteuse", out])
        said = "Made a GIF" + (" of the first 30 seconds" if facts["seconds"] > 30 else "")
    elif kind == "mp3":
        if not facts["audio"]:
            raise ValueError("This video has no sound to save.")
        out = folder / f"export{number}.mp3"
        _run(session, ["-i", source, "-vn", "-c:a", "libmp3lame", "-q:a", "2", out])
        said = "Saved the sound as an MP3"
    elif kind == "webm":
        out = folder / f"export{number}.webm"
        _run(session, ["-i", source, "-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0",
                       "-row-mt", "1", "-c:a", "libopus", out])
        said = "Made a WebM copy"
    elif kind == "mp4":
        return "The video is already an MP4. Use Download to save it"
    else:
        raise ValueError("I can export a GIF, an MP3, a WebM or an MP4.")
    session["exports"].append({"file": out, "kind": kind})
    return said


# ---------------------------------------------------------------------------
# A request
# ---------------------------------------------------------------------------

QUICK = (
    (r"undo( (that|it|this|the last (edit|change|one|step)))?", {"op": "undo"}, "Undone."),
    (r"(mute( it| this| the (video|sound|audio))?|remove the (sound|audio)|no sound)", {"op": "mute"}, "Sound removed."),
    (r"(make it |turn it )?(black and white|black & white|grayscale|greyscale)", {"op": "grayscale"}, "It is black and white now."),
    (r"(reset|start over|back to (the )?original)( the video)?", {"op": "reset"}, "Back to the video as you uploaded it."),
    (r"flip( it)?( (horizontally|left to right|sideways))?", {"op": "flip", "direction": "horizontal"}, "Flipped."),
    (r"(make it a |turn it into a |make it into a )(reel|short|tiktok)", {"op": "aspect", "ratio": "9:16", "mode": "crop"}, "It is upright now, 9 by 16."),
)


def _quick(message: str) -> dict | None:
    """A plan for the handful of requests that mean exactly one thing, word for word."""
    said = re.sub(r"^(please |can you |could you |now )+|( please)?[.!?]*$", "", message.strip().lower())
    for pattern, step, reply in QUICK:
        if re.fullmatch(pattern, said):
            return {"say": reply, "steps": [dict(step)]}
    return None


def handle(session: dict, session_id: str, message: str, live=None) -> dict:
    """One spoken or typed request. Returns the state plus "reply", "question" and "steps".
    `live` (see live.py) is told what is happening while the edit runs."""
    if not session["versions"]:
        return {**state(session, session_id), "steps": [], "question": None,
                "reply": "Upload a video first, then tell me what to do with it."}
    if not session["busy"].acquire(blocking=False):
        raise Busy("I am still working on the last edit.")
    done = []
    try:
        session["stop"] = False
        session["live"] = live
        if live:
            live.at("Working out the edit")
        current = session["versions"][-1]["file"]
        facts = probe(current)
        prompt = (
            f"Current video: {facts['seconds']} seconds long, {facts['width']}x{facts['height']}, "
            f"{facts['fps']} frames a second, {'has sound' if facts['audio'] else 'NO sound'}.\n"
            f"Extra clips waiting to be joined: {len(session['extras'])}.\n"
            f"Edits so far, oldest first: {'; '.join(label for v in session['versions'][1:] for label in v.get('labels', [v['label']])) or 'none'}.\n"
            # so that redoing a text or captions step can keep everything that was not asked to change
            + (f"The most recent edit was made with these steps, the last one last: "
               f"{json.dumps(session['versions'][-1]['steps'], ensure_ascii=False)}\n"
               if session["versions"][-1].get("steps") else "")
            + "".join(f"Earlier you asked: {q}\nThey answered: {a}\n" for q, a in session["history"][-3:])
            + f"Request: {message}"
        )
        # A few plain commands are understood here, which saves the wait for the planner.
        plan = _quick(message) or json.loads(ask_llm(SYSTEM, prompt, json_mode=True, fast=True) or "{}")
        if plan.get("question") or not plan.get("steps"):
            asked = plan.get("question") or "What should I change in the video?"
            session["history"].append((asked, ""))
            return {**state(session, session_id), "steps": [], "question": asked, "reply": asked}
        if session["history"] and not session["history"][-1][1]:
            session["history"][-1] = (session["history"][-1][0], message)

        pending = None                  # filter steps waiting to be rendered together

        def flush():
            nonlocal pending
            p, pending = pending, None
            if not p or not p["labels"]:
                return
            session["made"] = session.get("made", 0) + 1
            target = session["dir"] / f"edit{session['made']}.mp4"
            try:
                _render(session, p, target)
            except BaseException:
                target.unlink(missing_ok=True)
                raise
            # The steps are kept with the result, so one of them can be taken back later
            # by rendering the others again (see "undo" below).
            session["versions"].append({"file": target, "label": ", then ".join(p["labels"]),
                                        "labels": list(p["labels"]), "steps": list(p["steps"])})
            done.extend(p["labels"][p["redone"]:])
            if live:
                for label in p["labels"][p["redone"]:]:
                    live.step(label)

        try:
            for step in plan["steps"][:8]:
                op = step.get("op")
                if op in CHAINED:
                    if pending and op == "trim" and (pending["labels"]):
                        flush()         # a trim has to be the first thing in its pass
                    if pending is None:
                        pending = _new_pass(session["versions"][-1]["file"])
                    pending["labels"].append(_plan(session, step, pending))
                    pending["steps"].append(step)
                    continue
                flush()
                if op == "undo":
                    if len(session["versions"]) < 2:
                        raise ValueError("There is nothing to undo.")
                    gone = session["versions"].pop()
                    gone["file"].unlink(missing_ok=True)
                    done.append(f"Took back: {gone.get('labels', [gone['label']])[-1]}")
                    # Edits that were rendered together come back off one at a time: the
                    # ones before the last are lined up again, and render with whatever
                    # this request adds next, or on their own at the end.
                    kept = gone.get("steps", [])[:-1]
                    if kept:
                        pending = _new_pass(session["versions"][-1]["file"])
                        for again in kept:
                            pending["labels"].append(_plan(session, again, pending))
                            pending["steps"].append(again)
                        pending["redone"] = len(kept)
                elif op == "reset":
                    for gone in session["versions"][1:]:
                        gone["file"].unlink(missing_ok=True)
                    del session["versions"][1:]
                    done.append("Back to the video as uploaded")
                elif op == "export":
                    done.append(_export(session, step, session["versions"][-1]["file"], len(session["exports"])))
                else:
                    session["made"] = session.get("made", 0) + 1
                    target = session["dir"] / f"edit{session['made']}.mp4"
                    try:
                        label = _apply(session, step, session["versions"][-1]["file"], target)
                    except Exception:
                        target.unlink(missing_ok=True)
                        raise
                    session["versions"].append({"file": target, "label": label})
                    done.append(label)
            flush()
        except ValueError:
            # a later step could not be done: still render the ones before it
            flush()
            raise
        reply = str(plan.get("say") or "Done.")
    except Stopped:
        reply = "Stopped." + (" The edits before that are kept." if done else "")
    except json.JSONDecodeError:
        raise ValueError("I could not work out that edit. Try saying it another way.")
    except ValueError as e:
        if not done:
            raise
        reply = f"I did part of it, then stopped: {e}"     # keep what worked
    finally:
        session["live"] = None
        session["busy"].release()
    return {**state(session, session_id), "steps": done, "question": None, "reply": reply}
