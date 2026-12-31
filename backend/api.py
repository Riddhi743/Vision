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
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
import psutil
from core import speech
from agents import analytics
from agents import browser_agent
from agents import computer_agent
from agents import chat
from core import llm
from devices import phone
from devices import whatsapp
from devices import app_window
from agents import research
from core import data
from core import live
from agents import site_builder
from agents import video_editor

app = FastAPI(title="VISION API")


@app.on_event("startup")
def load_speech_in_background():
    # Whisper takes a while to load (and far longer to download the first time).
    # Start now, without holding up the API, so the first spoken request is not the one that waits.
    speech.warm()
    psutil.cpu_percent(interval=None)   # starts the clock for the system monitor's first reading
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
        "cpu": psutil.cpu_percent(interval=None),  # since the last time it was asked: no waiting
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
    return {**phone.status(), "contacts": phone.contacts(), "whatsapp": whatsapp.installed()}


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


WHATSAPP_PLAN = """A request to a voice console follows. It asks to do something on WhatsApp.
Work out what, and reply as JSON:
{"action": "message" | "call" | "video", "who": "...", "text": "..."}
- action: "message" to send a text, "call" for a voice call, "video" for a video call.
- who: the person's name as said ("Rahul", "mom"), or the phone number if one was given.
  Empty if no one was named.
- text: for a message, exactly what to send, written as the user would write it to that
  person ("tell Rahul I will be late" gives "I will be late"). Keep their wording and
  meaning; do not add greetings, names or anything they did not say. If the original
  words are given in another language, write the message in that language and script.
  Empty when no message was given, and always empty for calls."""


ROUTE = """You sort requests for a voice console called VISION. A request follows, typed in a
hurry or heard by speech recognition, so it may be misspelt, run together or half in Hindi
written in English letters. Work out what the user means and reply as JSON:
{"agent": "...", "text": "...", "action": "...", "who": "..."}

text: the same request written clearly in English, spelling fixed ("whassupp" and "watsap"
are WhatsApp, "u tube" is YouTube). Keep names of people exactly as given. Do not add or
drop anything the user asked for, and do not answer the request.

agent: who should take it. Exactly one of:
- "whatsapp": send a WhatsApp message, or a WhatsApp voice or video call to a person. A
  "video call" to someone is a call, never video editing.
- "phone": an ordinary phone call to a person or number, with no mention of WhatsApp.
- "video": edit a video file the user uploaded: trim, cut, captions, subtitles, text on it,
  speed, join clips, make a reel or GIF, export.
- "website": build, design, change or copy (clone) a website or web page.
- "analytics": questions about an uploaded data file (CSV, Excel, JSON), charts of it.
- "research": research a topic in depth, market or competitor research, a report with sources.
- "browser": do something on a website or online service: open it, search it, watch or play
  something there, shop, order, book, fill in a form.
- "computer": do something on this PC: open or close an installed app, files and folders,
  settings, volume, screenshots, battery, shut down.
- "chat": everything else: questions, conversation, greetings, explanations, writing, and
  anything you are not sure about. Opening something that could be either an installed app or
  a website is "chat" too; chat knows which apps are installed and passes it on.

action and who are only for "whatsapp" and "phone"; leave them "" otherwise.
action: "message" to send a text, "call" for a voice call, "video" for a video call.
who: the person's name exactly as given ("Rahul", "mom"), or the phone number if one was
given. "" if no one was named."""
ROUTES = {"whatsapp", "phone", "video", "website", "analytics", "research", "browser", "computer", "chat"}


class RouteBody(BaseModel):
    text: str


@app.post("/api/route")
def route(body: RouteBody):
    """Read a new request as a whole: which agent it is for, and what it says with the
    spelling put right. The console falls back on its keyword rules when this fails."""
    said = body.text.strip()[:2000]
    try:
        got = json.loads(llm.ask_llm(ROUTE, "Request: " + said, json_mode=True, fast=True))
    except Exception as e:
        raise HTTPException(503, f"I could not work that out: {e}")
    agent = got.get("agent") if got.get("agent") in ROUTES else "chat"
    out = {"agent": agent, "text": str(got.get("text") or "").strip() or said, "who": str(got.get("who") or "").strip()}
    if agent == "whatsapp" and got.get("action") in ("call", "video"):
        # A call needs nothing more worked out, so its plan goes back with this answer and the
        # console does not have to ask again. (A message is planned on its own: its wording matters.)
        out["plan"] = _wa_plan(got["action"], out["who"], "")
    return out


class WhatsAppPlanBody(BaseModel):
    text: str                       # the request in English
    original: str = ""              # as it was said, when that was another language


@app.post("/api/whatsapp/plan")
def whatsapp_plan(body: WhatsAppPlanBody):
    """Work out who a WhatsApp request is for and what it should do. Sends nothing."""
    said = "Request: " + body.text
    if body.original and body.original != body.text:
        said += "\nOriginal words: " + body.original
    try:
        plan = json.loads(llm.ask_llm(WHATSAPP_PLAN, said, json_mode=True, fast=True))
    except Exception as e:
        raise HTTPException(503, f"I could not work that out: {e}")
    action = plan.get("action") if plan.get("action") in ("message", "call", "video") else "message"
    return _wa_plan(action, str(plan.get("who") or "").strip(), str(plan.get("text") or "").strip())


def _wa_plan(action: str, who: str, text: str) -> dict:
    """Who a WhatsApp request is for, from VISION's contacts or as the name saved in WhatsApp."""
    out = {"action": action, "name": "", "number": "", "text": text if action == "message" else "",
           "installed": whatsapp.installed()}
    if not who:
        return {**out, "question": "Who on WhatsApp?"}
    try:
        return {**out, **phone.resolve(who), "question": None}
    except ValueError:
        # Not in VISION's contacts: taken as the name the person is saved under in WhatsApp.
        return {**out, "name": " ".join(who.split()), "number": "", "question": None}


class WhatsAppWhoBody(BaseModel):
    action: str = "call"            # "call" or "video"
    who: str = ""


@app.post("/api/whatsapp/who")
def whatsapp_who(body: WhatsAppWhoBody):
    """The plan for a call whose words were plain enough to read without a model."""
    return _wa_plan("video" if body.action == "video" else "call", " ".join(body.who.split()), "")


class WhatsAppBody(BaseModel):
    number: str = ""
    name: str = ""                  # used when there is no number: the name saved in WhatsApp
    text: str = ""
    video: bool = False


@app.post("/api/whatsapp/send")
def whatsapp_send(body: WhatsAppBody):
    """Send a WhatsApp message. The console asks the user to confirm before calling this."""
    try:
        return {"message": whatsapp.message(body.number, body.text, body.name)}
    except whatsapp.Ask as e:           # nothing sent: the console asks about the person and carries on
        return {"message": str(e), "ask": {"closest": e.closest}}
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"The message could not be sent: {e}")


@app.post("/api/whatsapp/call")
def whatsapp_call(body: WhatsAppBody):
    """Start a WhatsApp call. The console asks the user to confirm before calling this."""
    try:
        return {"message": whatsapp.call(body.number, body.video, body.name)}
    except whatsapp.Ask as e:           # no call made: the console asks about the person and carries on
        return {"message": str(e), "ask": {"closest": e.closest}}
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"The call could not be started: {e}")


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
    # For the computer agent: which app windows were open, to spot the one it opens.
    seen = {w["id"] for w in app_window.windows()} if label == "computer" else set()
    mine = app_window.front()
    try:
        out = agent.handle(session, body.message)
    except agent.Busy as e:
        raise HTTPException(409, str(e))
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"The {label} agent failed: {e}")
    if label == "computer":
        out["window"] = opened_window(seen, mine, out.get("steps") or [])
    return {"session_id": session_id, **out}


def opened_window(seen: set, mine: int, steps: list):
    """The app window the computer agent just opened or brought forward, now shown in the
    preview panel and put behind VISION's own window. None when there is none."""
    try:
        pick = None
        # A new app takes a moment to show its window: wait for it only when something was opened.
        opening = any(re.search(r"\bopen|start-process|launch", str(step), re.I) for step in steps)
        for _ in range(12 if opening else 1):
            time.sleep(0.3)
            now = app_window.windows()
            fresh = [w for w in now if w["id"] not in seen]
            front = app_window.front()
            pick = fresh[0] if fresh else next((w for w in now if w["id"] == front and front != mine), None)
            if pick:
                break
        if not pick:
            return None
        app_window.attach(pick["id"], behind=mine)
        return pick
    except Exception:
        return None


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


class ScreenAct(BaseModel):
    kind: str                           # click, scroll, type, key, go, back, forward, reload, open, window, refresh, size
    width: int = 0                      # "size": the screen to show the page or app on
    height: int = 0
    x: float = 0
    y: float = 0
    dy: float = 0
    double: bool = False
    text: str = ""
    key: str = ""
    url: str = ""
    show: bool = False


@app.get("/api/browse/screen")
def browse_screen(have: int = 0):
    """The agent's browser as a picture, for the preview panel. `have` is the stamp of the
    picture the caller already holds; the picture is only sent again when it has changed."""
    return browser_agent.screen(have)


@app.post("/api/browse/act")
def browse_act(body: ScreenAct):
    """The user works the agent's browser by hand from the preview panel."""
    try:
        return browser_agent.control(body.model_dump())
    except browser_agent.Busy as e:
        raise HTTPException(409, str(e))
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"That did not work in the browser: {str(e)[:200]}")


class AttachBody(BaseModel):
    id: int


@app.get("/api/app/windows")
def app_windows():
    """The app windows that are open, for the preview panel's list."""
    return {"windows": app_window.windows()}


@app.post("/api/app/attach")
def app_attach(body: AttachBody):
    """Show this app window in the preview panel."""
    try:
        return app_window.attach(body.id)
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.get("/api/app/screen")
def app_screen(have: int = 0):
    """A live picture of the app window that is shown in the preview panel."""
    return app_window.screen(have)


@app.get("/api/app/frame")
def app_frame(have: int = 0):
    """The next picture of the app window, the moment it changes (waits up to two seconds)."""
    got = app_window.frame(have)
    if not got:
        return Response(status_code=204)
    return Response(got[1], media_type="image/jpeg", headers={"X-Stamp": str(got[0]), "Cache-Control": "no-store"})


@app.post("/api/app/act")
def app_act(body: ScreenAct):
    """The user clicks, scrolls or types on an app window from the preview panel."""
    try:
        return app_window.control(body.model_dump())
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(503, f"That did not work in the app: {str(e)[:200]}")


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


# The screen itself, once it has been built (start.bat does that). With this the whole app
# runs from this one server at http://localhost:8000. Last, so every /api address wins.
SCREEN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vision-frontend", "dist")
if os.path.isfile(os.path.join(SCREEN, "index.html")):
    app.mount("/", StaticFiles(directory=SCREEN, html=True), name="screen")
