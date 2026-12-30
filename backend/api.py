"""VISION API: the bridge between the React frontend and the agents.

Run it from the folder that holds analytics.py, data.py and site_builder.py:

    pip install fastapi uvicorn python-multipart
    uvicorn api:app --reload --port 8000

The frontend reaches it through the Vite proxy at /api.
"""
import json
import os
import subprocess
import re
import threading
import time
import uuid
from types import SimpleNamespace

from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
import psutil
import speech
import analytics
import browser_agent
import computer_agent
import chat
import llm
import phone
import research
import data
import live
import site_builder
import video_editor

app = FastAPI(title="VISION API")


@app.on_event("startup")
def load_speech_in_background():
    # Whisper takes a while to load (and far longer to download the first time).
    # Start now, without holding up the API, so the first spoken request is not the one that waits.
    speech.warm()
    threading.Thread(target=llm.connect, daemon=True).start()
    # Listing the installed apps takes a couple of seconds; have it ready for the first request.
    threading.Thread(target=computer_agent.machine_facts, daemon=True).start()
    threading.Thread(target=video_editor.clean_old, daemon=True).start()

MAX_BYTES = 20 * 1024 * 1024          # largest upload accepted
MAX_ROWS = 200                        # most rows sent back to the browser
KEEP = 20                             # datasets and sites kept in memory
ALLOWED_EXT = (".csv", ".xlsx", ".json")

# In-memory stores. Fine for a prototype on one machine; emptied on restart.
DATASETS: dict[str, dict] = {}
BROWSES: dict[str, dict] = {}           # session_id -> session (see browser_agent.new_session)
COMPUTERS: dict[str, dict] = {}         # session_id -> session (see computer_agent.new_session)
CHATS: dict[str, list] = {}             # chat_id -> conversation lines (see chat.reply)
VIDEOS: dict[str, dict] = {}            # session_id -> session (see video_editor.new_session)
SITES: dict[str, dict] = {}             # site_id -> session (see site_builder.new_session)
MAX_IMAGE_CHARS = 7_000_000             # about 5 MB once decoded, the most the model accepts


LIVES: dict[str, live.Live] = {}        # live_id -> what a running request is doing (see live.py)
LIVE_ID = re.compile(r"^[0-9a-f]{8,64}$")


def watched(live_id: str | None) -> live.Live:
    """A place for an agent to say what it is doing. Readable only when the request named an id."""
    watching = live.Live()
    if live_id and LIVE_ID.match(live_id):
        remember(LIVES, live_id, watching)
    return watching


@app.get("/api/live/{live_id}")
def live_read(live_id: str, run: int = -1, at: int = 0, page: int = 0):
    """What a running request has done since the caller last looked."""
    watching = LIVES.get(live_id)
    if watching is None:
        return {"stage": "", "percent": None, "mode": None, "run": 0, "restart": False, "code": "",
                "html": None, "html_seq": 0, "steps": [], "done": False}
    return watching.read(run, max(0, at), page)


def remember(store: dict, key: str, value) -> None:
    store[key] = value
    while len(store) > KEEP:
        store.pop(next(iter(store)))


def table(df) -> dict:
    """A DataFrame as JSON the browser can render (NaN becomes null)."""
    head = df.head(MAX_ROWS)
    return {
        "columns": [str(c) for c in df.columns],
        "rows": json.loads(head.to_json(orient="values", date_format="iso")),
        "total": int(len(df)),
    }


@app.get("/api/health")
def health():
    return {"ok": True, "model": llm.MODEL}


_gpu_seen = {"at": 0.0, "value": None}


def gpu_percent():
    """How busy the NVIDIA card is, or None without one. Asked at most every three seconds."""
    if time.time() - _gpu_seen["at"] > 3:
        _gpu_seen["at"] = time.time()
        try:
            out = subprocess.run(
                ["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=3,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            _gpu_seen["value"] = float(out.stdout.strip().splitlines()[0])
        except Exception:
            _gpu_seen["value"] = None
    return _gpu_seen["value"]


@app.get("/api/system")
def system():
    """Live load of this PC, for the system monitor: each a percentage in use."""
    return {
        "cpu": psutil.cpu_percent(interval=0.2),   # measured over a fifth of a second
        "ram": psutil.virtual_memory().percent,
        "gpu": gpu_percent(),
        "disk": psutil.disk_usage(os.environ.get("SystemDrive", "C:") + "\\").percent,
    }


class ChatBody(BaseModel):
    message: str
    chat_id: str | None = None


@app.post("/api/chat")
def chat_endpoint(body: ChatBody):
    """General questions. Send the returned chat_id back to keep the conversation going."""
    chat_id = body.chat_id or uuid.uuid4().hex
    turns = CHATS.get(chat_id, [])
    found = None
    try:
        answer = chat.reply(body.message, turns)
        if answer in chat.HANDOFFS:
            # Something to do, not to answer: the console sends it on to that agent.
            return {"chat_id": chat_id, "reply": "", "research": None, "handoff": chat.HANDOFFS[answer]}
        if answer == chat.NEEDS_RESEARCH:
            # It needs live information: look it up, and keep the same conversation going.
            found = research.answer(body.message, turns)
            answer = found["spoken"]
            if found.get("asks"):               # it asked a question instead of searching
                found = None
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"The assistant is unavailable: {e}")
    remember(CHATS, chat_id, turns)
    return {"chat_id": chat_id, "reply": answer, "research": found}


class ResearchBody(BaseModel):
    question: str
    chat_id: str | None = None


@app.post("/api/research")
def research_endpoint(body: ResearchBody):
    """Look a question up on the web. Shares its conversation with /api/chat."""
    chat_id = body.chat_id or uuid.uuid4().hex
    turns = CHATS.get(chat_id, [])
    try:
        found = research.answer(body.question, turns)
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"The research agent failed: {e}")
    remember(CHATS, chat_id, turns)
    return {"chat_id": chat_id, "reply": found["spoken"], "research": None if found.get("asks") else found}


@app.post("/api/upload")
def upload(file: UploadFile = File(...)):
    name = file.filename or ""
    if not name.lower().endswith(ALLOWED_EXT):
        raise HTTPException(400, "Upload a .csv, .xlsx or .json file.")
    raw = file.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "That file is larger than 20 MB.")
    try:
        # data.load expects Streamlit's upload object: a name and getvalue().
        df, source = data.load(SimpleNamespace(name=name, getvalue=lambda: raw))
    except Exception as e:
        raise HTTPException(400, f"Could not read the file: {e}")

    dataset_id = uuid.uuid4().hex
    remember(DATASETS, dataset_id, {"df": df, "source": source, "history": []})
    return {
        "dataset_id": dataset_id,
        "source": source,
        "rows": int(len(df)),
        "columns": [str(c) for c in df.columns],
        "issues": data.validate(df),
        "preview": table(df.head(10)),
    }


class AskBody(BaseModel):
    dataset_id: str
    question: str
    share_values: bool = False


@app.post("/api/ask")
def ask(body: AskBody):
    ds = DATASETS.get(body.dataset_id)
    if ds is None:
        raise HTTPException(404, "That dataset is no longer loaded. Upload it again.")
    start = time.time()
    try:
        out = analytics.answer(ds["df"], body.question, ds["history"], body.share_values)
    except Exception as e:
        raise HTTPException(422, f"Could not answer: {e}")
    ds["history"].append({"question": body.question, "sql": out.get("sql"), "asked": out.get("question")})
    del ds["history"][:-analytics.MAX_HISTORY]
    result = out.get("result")
    return {
        "question": body.question,
        # When the analyst needs to know more, its question is what gets shown and spoken.
        "explanation": out.get("question") or out.get("explanation", ""),
        "sql": out.get("sql", ""),
        "assumptions": out.get("assumptions", ""),
        "source": ds["source"],
        "seconds": round(time.time() - start, 2),
        "table": None if result is None else table(result),
    }


@app.get("/api/phone")
def phone_status():
    """Whether a phone is connected for calls, and the saved contacts."""
    return {**phone.status(), "contacts": phone.contacts()}


class ContactBody(BaseModel):
    name: str
    number: str = ""


@app.post("/api/phone/contacts")
def phone_contact_save(body: ContactBody):
    try:
        return {"contacts": phone.save_contact(body.name, body.number)}
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.post("/api/phone/contacts/remove")
def phone_contact_remove(body: ContactBody):
    return {"contacts": phone.remove_contact(body.name)}


class WhoBody(BaseModel):
    who: str


@app.post("/api/phone/resolve")
def phone_resolve(body: WhoBody):
    """Find the number for a name, or accept a spoken number. Does not call."""
    try:
        return {**phone.resolve(body.who), **phone.status()}
    except ValueError as e:
        raise HTTPException(422, str(e))


class CallBody(BaseModel):
    number: str


@app.post("/api/phone/call")
def phone_call(body: CallBody):
    """Start the call in Phone Link. The console asks the user to confirm before calling this."""
    try:
        return {"message": phone.call(body.number)}
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"The call could not be started: {e}")


class WorkBody(BaseModel):
    message: str
    session_id: str | None = None
    live_id: str | None = None          # read /api/live/{live_id} to follow the request


class StopBody(BaseModel):
    session_id: str


def work(agent, store: dict, body: WorkBody, label: str):
    """Shared by the browser and computer agents. "waiting" is "question" or "confirm" when
    the agent needs the user's answer before going on; send it with the same session_id."""
    session_id = body.session_id or uuid.uuid4().hex
    session = store.get(session_id) or agent.new_session()
    remember(store, session_id, session)        # stored first, so /stop can reach a running request
    try:
        out = agent.handle(session, body.message)
    except agent.Busy as e:
        raise HTTPException(409, str(e))
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"The {label} agent failed: {e}")
    return {"session_id": session_id, **out}


def stop(store: dict, body: StopBody):
    session = store.get(body.session_id)
    if session:
        session["stop"] = True                  # checked before the agent's next step
    return {"ok": True}


@app.post("/api/browse")
def browse(body: WorkBody):
    """Do something on a website, in a real browser window."""
    return work(browser_agent, BROWSES, body, "browser")


@app.post("/api/browse/stop")
def browse_stop(body: StopBody):
    return stop(BROWSES, body)


@app.post("/api/computer")
def computer(body: WorkBody):
    """Do something on this PC: open apps and files, look things up, run commands."""
    return work(computer_agent, COMPUTERS, body, "computer")


@app.post("/api/computer/stop")
def computer_stop(body: StopBody):
    return stop(COMPUTERS, body)


# ---------------------------------------------------------------------------
# Video editing
# ---------------------------------------------------------------------------

VIDEO_ID = re.compile(r"^[0-9a-f]{8,64}$")
VIDEO_FILE = re.compile(r"^[A-Za-z0-9_]+\.(mp4|gif|mp3|webm)$")
VIDEO_KEEP = 4                          # videos are large: keep only the last few sessions


def video_session(session_id: str | None) -> tuple[str, dict]:
    session_id = session_id or uuid.uuid4().hex
    if not VIDEO_ID.match(session_id):
        raise HTTPException(422, "That video session id is not valid.")
    session = VIDEOS.get(session_id)
    if session is None:
        session = VIDEOS[session_id] = video_editor.new_session()
        while len(VIDEOS) > VIDEO_KEEP:
            video_editor.discard(VIDEOS.pop(next(iter(VIDEOS))))
    return session_id, session


def video_call(run):
    try:
        return run()
    except video_editor.Busy as e:
        raise HTTPException(409, str(e))
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"The video agent failed: {e}")


@app.post("/api/video/upload")
def video_upload(file: UploadFile = File(...), session_id: str = Form(""), live_id: str = Form("")):
    """Add a video. The first one is the video being edited; later ones wait to be joined on."""
    session_id, session = video_session(session_id or None)
    watching = watched(live_id or None)
    try:
        return video_call(lambda: video_editor.add_clip(session, session_id, file.filename or "", file.file, watching))
    finally:
        watching.done = True


@app.post("/api/video")
def video(body: WorkBody):
    """Edit the uploaded video as asked. "question" is set when it needs to know more first."""
    session_id, session = video_session(body.session_id)
    watching = watched(body.live_id)
    try:
        return video_call(lambda: video_editor.handle(session, session_id, body.message, watching))
    finally:
        watching.done = True


@app.post("/api/video/stop")
def video_stop(body: StopBody):
    session = VIDEOS.get(body.session_id)
    if session:
        video_editor.stop(session)
    return {"ok": True}


@app.get("/api/video/file/{session_id}/{name}")
def video_file(session_id: str, name: str, download: bool = False):
    """A video or export made in this session. Only files of that session can be read."""
    session = VIDEOS.get(session_id)
    if not session or not session.get("dir") or not VIDEO_FILE.match(name):
        raise HTTPException(404, "That file is not available any more.")
    path = session["dir"] / name
    if not path.is_file():
        raise HTTPException(404, "That file is not available any more.")
    return FileResponse(path, filename=f"vision-{name}" if download else None)


class SiteBody(BaseModel):
    instruction: str
    site_id: str | None = None
    image: str | None = None            # reference image, base64 without the data: prefix
    image_type: str = "image/jpeg"
    drop_image: bool = False            # forget the reference image of this session
    live_id: str | None = None          # read /api/live/{live_id} to watch the page being made


@app.post("/api/site")
def site(body: SiteBody):
    """Build or revise a site. Returns the page in "html", or a "question" when the
    builder needs to know more first; the other one is null."""
    site_id = body.site_id or uuid.uuid4().hex
    session = SITES.get(site_id) or site_builder.new_session()
    watching = watched(body.live_id)
    try:
        if body.drop_image:
            session["image"] = session["shot"] = None
        if body.image:
            if len(body.image) > MAX_IMAGE_CHARS:
                raise ValueError("That image is too large. Use one under 5 MB.")
            site_builder.set_image(session, body.image_type, body.image)
        out = site_builder.build(body.instruction, session, watching)
    except Exception as e:
        raise HTTPException(422, str(e))
    finally:
        watching.done = True
    remember(SITES, site_id, session)
    return {"site_id": site_id, **out}

@app.post("/api/transcribe")
def transcribe(file: UploadFile = File(...), language: str = Form("")):
    """`language` is the code of the language the user chose to speak in ("en", "hi"); empty to detect it."""
    raw = file.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "That recording is too long.")
    try:
        return speech.hear(raw, language=language[:2].lower() or None)
    except Exception as e:
        raise HTTPException(503, f"Speech recognition is unavailable: {e}")


@app.post("/api/wake")
def wake(file: UploadFile = File(...), language: str = Form("")):
    """Does this bit of speech start with "Hey Vision"? Checked on this computer only."""
    raw = file.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "That recording is too long.")
    try:
        return speech.wake(raw, language=language[:2].lower() or None)
    except Exception as e:
        raise HTTPException(503, f"Speech recognition is unavailable: {e}")


class TranslateBody(BaseModel):
    text: str
    target: str
    source: str = "en"


@app.post("/api/translate")
def translate(body: TranslateBody):
    try:
        return {"text": speech.translate(body.text, body.target, body.source)}
    except Exception as e:
        raise HTTPException(503, f"Translation is unavailable: {e}")


class SpeakBody(BaseModel):
    text: str
    language: str = "en"


@app.post("/api/speak")
def speak(body: SpeakBody):
    try:
        audio = speech.speak(body.text, body.language)
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"The voice is unavailable: {e}")
    return Response(audio, media_type="audio/wav")