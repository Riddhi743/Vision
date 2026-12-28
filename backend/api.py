"""VISION API: the bridge between the React frontend and the agents.

Run it from the folder that holds analytics.py, data.py and site_builder.py:

    pip install fastapi uvicorn python-multipart
    uvicorn api:app --reload --port 8000

The frontend reaches it through the Vite proxy at /api.
"""
import json
import threading
import time
import uuid
from types import SimpleNamespace

from fastapi import FastAPI, File, HTTPException, Response, UploadFile
from pydantic import BaseModel
import speech
import analytics
import browser_agent
import computer_agent
import chat
import llm
import phone
import research
import data
import site_builder

app = FastAPI(title="VISION API")


@app.on_event("startup")
def load_speech_in_background():
    # Whisper takes a while to load (and far longer to download the first time).
    # Start now, without holding up the API, so the first spoken request is not the one that waits.
    speech.warm()
    # Listing the installed apps takes a couple of seconds; have it ready for the first request.
    threading.Thread(target=computer_agent.machine_facts, daemon=True).start()

MAX_BYTES = 20 * 1024 * 1024          # largest upload accepted
MAX_ROWS = 200                        # most rows sent back to the browser
KEEP = 20                             # datasets and sites kept in memory
ALLOWED_EXT = (".csv", ".xlsx", ".json")

# In-memory stores. Fine for a prototype on one machine; emptied on restart.
DATASETS: dict[str, dict] = {}
BROWSES: dict[str, dict] = {}           # session_id -> session (see browser_agent.new_session)
COMPUTERS: dict[str, dict] = {}         # session_id -> session (see computer_agent.new_session)
CHATS: dict[str, list] = {}             # chat_id -> conversation lines (see chat.reply)
SITES: dict[str, dict] = {}             # site_id -> session (see site_builder.new_session)
MAX_IMAGE_CHARS = 7_000_000             # about 5 MB once decoded, the most the model accepts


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
    return {"chat_id": chat_id, "reply": found["spoken"], "research": found}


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
    ds["history"].append({"question": body.question, "sql": out.get("sql")})
    result = out.get("result")
    return {
        "question": body.question,
        "explanation": out.get("explanation", ""),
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


class SiteBody(BaseModel):
    instruction: str
    site_id: str | None = None
    image: str | None = None            # reference image, base64 without the data: prefix
    image_type: str = "image/jpeg"
    drop_image: bool = False            # forget the reference image of this session


@app.post("/api/site")
def site(body: SiteBody):
    """Build or revise a site. Returns the page in "html", or a "question" when the
    builder needs to know more first; the other one is null."""
    site_id = body.site_id or uuid.uuid4().hex
    session = SITES.get(site_id) or site_builder.new_session()
    try:
        if body.drop_image:
            session["image"] = None
        if body.image:
            if len(body.image) > MAX_IMAGE_CHARS:
                raise ValueError("That image is too large. Use one under 5 MB.")
            site_builder.set_image(session, body.image_type, body.image)
        out = site_builder.build(body.instruction, session)
    except Exception as e:
        raise HTTPException(422, str(e))
    remember(SITES, site_id, session)
    return {"site_id": site_id, **out}

@app.post("/api/transcribe")
def transcribe(file: UploadFile = File(...)):
    raw = file.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "That recording is too long.")
    try:
        return speech.hear(raw)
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