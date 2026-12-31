# VISION work log

A short record of what was done on VISION each day. The newest day is at the top.

## How to add a day

Copy this block to the top of the list, under this section, and fill it in at the end of the day. Keep it short and plain: someone who was not there should understand it.

```
## YYYY-MM-DD

**Done**
- What was added or changed, in one line each.

**Fixed**
- What was broken, and what it does now.

**Not tested yet**
- Anything that was changed but not tried for real.

**Next**
- What is planned for the next day.
```

Do not write passwords, API keys, phone numbers or names of contacts in this file. It is uploaded to GitHub.

---

## 2026-12-31

This entry also covers everything done since the upload on 30 December.

**Done**
- Websites now open inside VISION's preview panel. You can click, scroll and type on the page yourself, use the address bar, or tell VISION what to do. The real browser window is kept off the screen.
- Installed apps (Spotify, Calculator and others) show in the preview panel too, as a live picture that updates about 12 times a second. Clicks, scrolling, typing and pointer movement on the picture work the real app, which stays in the background.
- Laptop, Tablet and Phone buttons on the preview: a website gets that screen size and switches to its mobile layout; an app's real window is resized.
- A request reader: every new request is first read by the model, which fixes misspelt or misheard words and picks the agent. Plain call commands ("whatsapp call Mom", "call Rahul") are read instantly without the model.
- WhatsApp messages and voice and video calls through the WhatsApp desktop app.
- Calls start straight away, with no yes or no step. VISION asks only when the person is unclear: the name is not found, WhatsApp has it under a longer name, nobody was named, or a bare phone number was given. Messages are still read back before they are sent.
- A spending limit for orders (`ORDER_LIMIT`, 2,000 by default) and a record of approved orders.
- One request box for everything, with a strip showing which agent it is attached to.
- The code was reorganised: the backend into `agents/`, `core/` and `devices/`; the frontend into `components/`, `hooks/`, `lib/` and `styles/`. Unused files and about 1,600 lines of unused styles were removed.
- `start.bat` starts everything with one double-click.
- Speed: the screen uses less processor when idle, repeated model calls reuse cached prompts, and the system-load check no longer waits a quarter of a second.

**Fixed**
- "open wikipedia.org" went to the computer agent and opened a separate window. Websites now always open in the preview.
- Clicking an app in the preview made it flash to the front of the screen. It is now kept invisible while it takes the click.
- App clicks were slow because the app was woken for every click. It is now kept ready while the pointer is on the preview: a click shows in about a tenth of a second on a test window.
- "whassup call ..." and "whatsupp video call ..." went to the computer agent or the video editor. They now go to WhatsApp.
- A WhatsApp call took about 10 seconds because the WhatsApp window was read in full about ten times. It now reads only what it needs.
- WhatsApp could mistake a chat that was already open for the person asked for. It now accepts only the chat that matches the person it searched for.
- After "I could not find that name", typing the name again started a new request. It now carries on with the same call or message.
- "call Mom" typed as an answer to a yes or no question counted as yes. Only a plain yes does now.

**Not tested yet**
- A real WhatsApp call from start to finish after today's speed-up and fixes. Only the steps up to finding the person in the search were tried for real; the rest was checked with the calling step replaced by a fake.
- Play, Next and choosing a song in Spotify through the preview.
- Voice input for the new features (they were tested by typing).
- `start.bat` itself.

**Next**
- Try a real WhatsApp call and time it.
- Decide which Google services to connect first.

## 2026-12-30

**Done**
- Video editor: trim, cut, reel and square shapes, captions, text, speed, fades, joining clips, GIF and MP3 export, with undo.
- Copying a website from its address, its name or a screenshot.
- Live preview and code view while a website is being built.
- The blue glass "deck" dashboard.

## 2026-12-29

**Done**
- First version of the VISION voice console: the screen with sound, chat, website builder, browser agent, research, phone calls through Phone Link, computer control and the "Hey Vision" wake phrase.
