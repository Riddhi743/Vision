# VISION

A Jarvis-style voice console for Windows. You talk or type; VISION answers, researches, builds websites, drives a browser and controls the PC. It is built on the Claude API.

## What it can do

| Agent | What it does |
|---|---|
| Chat | Answers general questions and routes each request to the right agent |
| Research | Searches the web, reads pages and reports what trustworthy sources say, with links |
| Website builder | Builds a single-page site from a description or a reference image, copies a live page from its address in a few seconds, and edits either by voice |
| Data analyst | Answers questions about an uploaded CSV or Excel file |
| Browser | Opens sites in Chrome, finds things and can order, only after you confirm |
| Computer | Opens apps, runs PowerShell and writes files; anything that changes the PC asks first |
| Video editor | Edits an uploaded video by voice: trim, cut out a part, reel and square shapes, captions from the speech, text, speed, fades, joining clips, GIF and MP3 export, with undo. Runs on your machine with a bundled FFmpeg |
| Phone | Places calls through Windows Phone Link when a phone is paired, after you confirm |
| Voice | Hold Space to talk, or switch on "Wake" and say "Hey Vision". Speech to text in English, Hindi and other Indian languages runs on your own machine; replies are spoken by the browser |

## Requirements

- Windows 10 or 11 (the computer and phone agents are Windows-only)
- Python 3.10 or newer
- Node.js 20 or newer
- Google Chrome or Microsoft Edge
- A Claude API key
- Optional: an NVIDIA graphics card for fast speech to text

## Setup

### 1. Backend

```powershell
cd backend
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env
```

Open `.env` and paste your key after `ANTHROPIC_API_KEY=`.

With an NVIDIA graphics card, also run:

```powershell
pip install -r requirements-gpu.txt
```

Start the server:

```powershell
uvicorn api:app --reload --port 8000
```

The first start downloads the speech model (about 1.5 GB).

### 2. Frontend

In a second terminal:

```powershell
cd vision-frontend
npm install
npm run dev
```

Open the address Vite prints, normally http://localhost:5173.

## Settings

All settings live in `backend/.env`; `backend/.env.example` lists them.

| Setting | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | Required |
| `CLAUDE_MODEL` | `claude-haiku-5-5` | Model for chat, routing and website building |
| `BROWSER_MODEL`, `COMPUTER_MODEL` | same as `CLAUDE_MODEL` | A stronger model makes these agents more reliable |
| `WHISPER_MODEL` | `medium` | Speech-to-text model on the graphics card |
| `WHISPER_LANGUAGE` | detect | Force one language, for example `hi` |
| `TTS_ENGINE` | `browser` | `parler` turns on the backend voice; it needs far more than 4 GB of graphics memory |

## Safety

- Orders, payments, calls and changes to the PC always wait for your yes.
- The computer agent refuses to read secret files such as `.env`.
- The browser agent keeps its logins in `backend/browser_profile`. That folder, `.env` and `contacts.json` are in `.gitignore` and must stay private.

## Known limits

- Some sites block automated browsers (Swiggy does).
- Calling needs a phone paired in Phone Link.
- Sessions are kept in memory and are lost when the backend restarts.

## Layout

```
backend/           FastAPI server and the agents
vision-frontend/   React + Vite console
```
