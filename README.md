# VISION

A Jarvis-style voice console for Windows. You talk or type; VISION answers, researches, builds websites, drives a browser and controls the PC. It is built on the Claude API.

## What it can do

| Agent | What it does |
|---|---|
| Chat | Answers general questions and passes jobs on to the right agent |
| Request reader | Reads every new request as a whole before anything else: fixes misheard or misspelt words ("whassupp" is WhatsApp) and picks the agent. Plain call commands are read instantly without it, and keyword rules take over if it is unavailable |
| Research | Searches the web, reads pages and reports what trustworthy sources say, with links |
| Website builder | Builds a single-page site from a description or a reference image, copies a live page from its address in a few seconds, and edits either by voice |
| Data analyst | Answers questions about an uploaded CSV or Excel file |
| Browser | Opens sites inside VISION's preview panel, where you can also click and type yourself; finds things and can order, only after you confirm and within your spending limit. Laptop, Tablet and Phone buttons give the page that screen size |
| Computer | Opens apps, runs PowerShell and writes files; anything that changes the PC asks first. An app it opens is shown live in the preview panel, where your clicks, scrolling and typing work the app itself while it stays in the background. The size buttons resize the real window |
| Video editor | Edits an uploaded video by voice: trim, cut out a part, reel and square shapes, captions from the speech, text, speed, fades, joining clips, GIF and MP3 export, with undo. Runs on your machine with a bundled FFmpeg |
| Phone | Places calls through Windows Phone Link when a phone is paired. A saved contact is called straight away; a bare number is read back first |
| WhatsApp | Sends messages and starts voice or video calls in the WhatsApp desktop app. A call starts straight away and only stops to ask when the name is unclear; a message is read back before it is sent |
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

### Everyday use: one click

Once both parts are set up, double-click `start.bat` in the project folder. It builds the
screen the first time, starts the server and opens VISION at http://localhost:8000. This
built version is lighter on the processor than `npm run dev`. After the code changes, run
`start.bat build` once so the screen is built again.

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
| `ORDER_LIMIT` | `2000` | The most one order may cost. Anything above it is refused, not asked about |
| `BROWSER_WINDOW` | `hide` | `show` keeps the browser agent's real window on screen as well as in the preview panel |

## Safety

- Orders, payments, WhatsApp messages and changes to the PC always wait for your yes.
- A call you ask for ("call Mom", "WhatsApp video call Mom") is made without a second question. VISION asks first only when it is unsure who you mean: the name is not found, WhatsApp has it under a longer name, or you gave a bare phone number.
- The computer agent refuses to read secret files such as `.env`.
- Passwords, OTPs and card details are typed by you, on the page in the preview panel. VISION never types or stores them and is not shown what those fields hold.
- The browser agent keeps its logins in `backend/browser_profile`. That folder, `.env`, `contacts.json` and `orders.json` (the record of orders you approved) are in `.gitignore` and must stay private.

## Known limits

- Some sites block automated browsers (Swiggy does).
- Calling needs a phone paired in Phone Link.
- Sessions are kept in memory and are lost when the backend restarts.
- While the backend restarts, the request reader is unavailable and the simpler keyword rules decide.
- The app preview works by keeping the app in front but invisible while your pointer is on it, so the keyboard goes to that app during that time.
- WhatsApp is driven through its window, so a WhatsApp update that renames its buttons can break messages and calls until the names are updated in `whatsapp.py`.

## Work log

What was done each day, and what is still untested, is written in [docs/WORKLOG.md](docs/WORKLOG.md). Add an entry there at the end of every working day.

## Layout

```
start.bat              starts everything with one double-click
docs/WORKLOG.md        the day-by-day record of the work
backend/
  api.py               the web server: every /api address is here
  agents/              one file per job
    chat.py              answers, and decides which agent takes a request
    research.py          web research with sources
    analytics.py         questions about an uploaded data file
    site_builder.py      builds and edits websites
    site_clone.py        copies a live page
    video_editor.py      edits videos with FFmpeg
    browser_agent.py     works websites in a real browser
    computer_agent.py    opens apps, runs commands, manages files
  core/                shared parts
    llm.py               the Claude client
    speech.py            speech to text, and the optional backend voice
    data.py              reads uploaded CSV and Excel files
    live.py              progress of a running request, for the live preview
  devices/             things outside VISION
    phone.py             calls through Phone Link, and the contacts
    whatsapp.py          messages and calls in the WhatsApp app
    app_window.py        shows an installed app's window in the preview panel
vision-frontend/src/
  hud/Hud.tsx          the main screen
  hud/config.ts        its words, lists and settings
  components/          the globe, the preview panel, the browser screen and other pieces
  hooks/               the microphone and the "Hey Vision" wake phrase
  lib/                 talking to the backend, agent routing, speech and sounds
  styles/              the look
```

Files the app writes (`browser_profile/`, `video_work/`, `contacts.json`, `orders.json`)
stay in `backend/` and are never uploaded.
