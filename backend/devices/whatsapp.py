"""WhatsApp messages and calls through the WhatsApp app on this PC.

WhatsApp has no way for another program to send a message or start a call, so this
drives the desktop app the way a person would:

    message()  opens the chat, types the text, then presses Send
    call()     opens the chat, then presses the voice or video call button

A chat is opened in one of two ways. With a phone number, by a whatsapp: link that names
the number and also types a piece of text: only the chat that link opened has that text
in its message box. With a name as it is saved in WhatsApp, by searching for it: the
message box is labelled with the name of the chat it belongs to, and that must be the
name asked for, letter for letter. If the open chat cannot be confirmed either way,
nothing is sent and no call is made.

The console asks the user to confirm before calling message() or call().
"""
import os
import re
import secrets
import subprocess
import threading
import time
from urllib.parse import quote

HOME_COUNTRY = "91"            # put in front of a ten-digit number given without a country code
APP = "5319275A.WhatsAppDesktop"
OPEN_WAIT = 25                 # seconds for the app to show the chat
MAX_TEXT = 3000                # longest message sent in one go
_busy = threading.Lock()       # one thing at a time: they share the one WhatsApp window
_installed = None


class Ask(ValueError):
    """Nothing was done because the person is not settled yet. `closest` is the chat WhatsApp
    has for the name that was asked for, to offer back; empty when it has none."""
    def __init__(self, message: str, closest: str = ""):
        super().__init__(message)
        self.closest = closest


def installed() -> bool:
    global _installed
    if _installed is None:
        try:
            out = subprocess.run(
                ["powershell", "-NoProfile", "-NonInteractive", "-Command",
                 f"(Get-AppxPackage -Name {APP} | Select-Object -First 1).Name"],
                capture_output=True, text=True, timeout=30,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            _installed = APP.lower() in out.stdout.lower()
        except Exception:
            return False
    return _installed


def _digits(number: str) -> str:
    """The number as WhatsApp wants it: digits only, country code first."""
    text = number.strip()
    digits = re.sub(r"\D", "", text)
    if not text.startswith("+"):
        if len(digits) == 11 and digits.startswith("0"):
            digits = digits[1:]
        if len(digits) == 10:
            digits = HOME_COUNTRY + digits
    if not 8 <= len(digits) <= 15:
        raise ValueError("That does not look like a full phone number. Include the country code.")
    return digits


def _auto():
    try:
        import uiautomation
        return uiautomation
    except ImportError:
        raise ValueError("WhatsApp control is not installed. Run: pip install uiautomation")


def _window(auto):
    window = auto.WindowControl(searchDepth=1, RegexName=".*WhatsApp.*", ClassName="WinUIDesktopWin32WindowClass")
    return window if window.Exists(0, 0) else None


def _all(control, depth=0, deep=False, _seen=None):
    """The controls inside this one, as (kind, name, control). Parts of the window come
    and go while it is read, so anything that has gone is skipped.

    Reading WhatsApp's window is slow (about two thousandths of a second a control, and
    there are hundreds), so only what is needed is read: a row of the chat list is given
    but not what is inside it, and the page is read once although WhatsApp lists it twice.
    `deep` reads inside the rows as well."""
    if depth > 60:
        return
    if _seen is None:
        _seen = {"pages": 0}
    try:
        children = control.GetChildren()
    except Exception:
        return
    for child in children:
        try:
            kind, name = child.ControlTypeName, child.Name or ""
        except Exception:
            continue
        if kind == "DocumentControl":
            _seen["pages"] += 1
            if _seen["pages"] > 1:
                continue                             # the same page a second time
        yield kind, name, child
        if deep or kind != "DataItemControl":
            yield from _all(child, depth + 1, deep, _seen)


def _text(control) -> str:
    """What is typed in a text box."""
    for read in (lambda: control.GetValuePattern().Value,
                 lambda: control.GetTextPattern().DocumentRange.GetText(-1),
                 lambda: control.GetLegacyIAccessiblePattern().Value):
        try:
            value = read()
            if value:
                return value
        except Exception:
            pass
    return " ".join(name for kind, name, _ in _all(control, deep=True) if kind == "TextControl" and name)


def _same(a: str, b: str) -> bool:
    squash = lambda s: re.sub(r"\s+", " ", s.replace("\u200b", "").replace("\xa0", " ")).strip()
    return squash(a) == squash(b)


TYPE_TO = "type a message to "     # the message box is named after the chat it belongs to


def _look(window, buttons: tuple = (), only_search: bool = False) -> dict:
    """What matters in the window right now: the message box, the name of the chat it
    belongs to, the search box, and the first button with one of these names. Reading
    stops as soon as all of them are found; `only_search` stops at the search box.

    The search box sits above the chat list. It is called "Search ..." while it is empty
    and has no name at all while something is typed in it."""
    found = {"box": None, "chat": "", "search": None, "button": None}
    in_list = False
    for kind, name, control in _all(window):
        if kind == "EditControl":
            low = name.lower()
            if found["box"] is None and low.startswith(TYPE_TO):
                found["box"], found["chat"] = control, name[len(TYPE_TO):].strip()
            elif found["search"] is None and (low.startswith("search") or (not name and not in_list)):
                found["search"] = control
        elif kind == "ButtonControl" and found["button"] is None and name in buttons:
            found["button"] = control
        elif kind in ("DataGridControl", "DataItemControl"):
            in_list = True
        if found["search"] and (only_search or (found["box"] and (found["button"] or not buttons))):
            break
    return found


def _press(control) -> None:
    try:
        control.GetInvokePattern().Invoke()
    except Exception:
        control.Click(simulateMove=False)


def _front(auto):
    """The WhatsApp window, opened and brought to the front, and its search box."""
    os.startfile("whatsapp://")
    end = time.time() + OPEN_WAIT
    while time.time() < end:
        window = _window(auto)
        search = _look(window, only_search=True)["search"] if window else None
        if search:
            try:
                window.SetActive(waitTime=0.05)
            except Exception:
                pass
            return window, search
        time.sleep(0.1)
    raise ValueError("WhatsApp did not open. Open it once and sign in, then try again.")


def _clear_search(auto, window, search=None) -> None:
    """Empty the search box, so the chat list is whole again. `search` is the box when the
    caller already has it, which saves reading the window."""
    try:
        search = search or _look(window, only_search=True)["search"]
        if search and not (search.Name or "").lower().startswith("search"):      # named only while empty
            search.Click(simulateMove=False, waitTime=0.05)
            auto.SendKeys("{Ctrl}a{Delete}", waitTime=0.05)
    except Exception:
        pass


def _open_name(auto, name: str, buttons: tuple):
    """Open the chat whose WhatsApp name is `name`, by searching for it. Returns the window
    and what _look() sees once that chat, and no other, is showing."""
    name = " ".join(name.split())
    window, search = _front(auto)
    # always by searching: quicker than reading which chat is open first
    search.Click(simulateMove=False, waitTime=0.05)
    auto.SendKeys("{Ctrl}a{Delete}", waitTime=0.05)
    try:
        kept = auto.GetClipboardText()
    except Exception:
        kept = None
    auto.SetClipboardText(name)
    auto.SendKeys("{Ctrl}v", waitTime=0.05)
    row, row_label = None, ""
    start = time.time()
    while time.time() - start < 8 and row is None:
        time.sleep(0.15)
        # a result is a row inside a row inside the list, near the top: reading stops at it
        for kind, label, control in _all(window, deep=True):
            if kind == "DataItemControl" and label.lower().startswith(name.lower()):
                row, row_label = control, label.lower()
                break
    if kept is not None:
        try:
            auto.SetClipboardText(kept)              # what the user had copied is put back
        except Exception:
            pass
    if row is None:
        _clear_search(auto, window, search)
        raise Ask(f"I could not find {name} on WhatsApp. Say the name as it is saved there.")
    row.Click(simulateMove=False, waitTime=0.05)
    # The chat is open when the message box is named after it. Whatever chat was open before
    # may still be showing for a moment, or for good if the click did not land, so only a chat
    # that goes with the row that was clicked counts: never the one that happened to be open.
    start = time.time()
    see, opened = {}, ""
    while time.time() - start < 8:
        see = _look(window, buttons)
        chat = see["chat"].lower() if see["box"] else ""
        fits = chat.startswith(name.lower()) and (row_label.startswith(chat) or time.time() - start > 2.5)
        if fits and (see["button"] or not buttons or time.time() - start > 3):
            opened = see["chat"]
            break
        time.sleep(0.1)
    if not opened:
        _clear_search(auto, window, search)
        raise ValueError(f"I found {name} on WhatsApp but the chat did not open, so I did nothing. Try once more.")
    if opened.lower() != name.lower():
        _clear_search(auto, window, search)
        raise Ask(f'On WhatsApp the closest chat is "{opened}".', opened)
    return window, see


def _open_number(auto, number: str, text: str, buttons: tuple):
    """Open the chat for this number with `text` typed in its box. Returns the window and
    what _look() sees once the box holds that text twice in a row, which only the chat the
    link opened does."""
    os.startfile(f"whatsapp://send?phone={_digits(number)}&text={quote(text)}")
    end = time.time() + OPEN_WAIT
    seen = 0
    time.sleep(1.0)
    while time.time() < end:
        window = _window(auto)
        if window:
            see = _look(window, buttons)
            if see["box"] and _same(_text(see["box"]), text) and (see["button"] or not buttons):
                seen += 1
                if seen >= 2:
                    return window, see
                time.sleep(0.4)
                continue
            # WhatsApp says so in a small box when the number is not on WhatsApp
            everything = list(_all(window))
            if any(kind == "TextControl" and re.search(
                    r"phone number shared via (url|link) is (invalid|not)|isn.t on WhatsApp", label, re.I)
                   for kind, label, _ in everything):
                for kind, label, control in everything:
                    if kind == "ButtonControl" and label in ("OK", "Ok", "Close"):
                        _press(control)
                        break
                raise ValueError("That number is not on WhatsApp.")
        seen = 0
        time.sleep(0.5)
    if not _window(auto):
        raise ValueError("WhatsApp did not open. Open it once and sign in, then try again.")
    raise ValueError("I could not confirm that WhatsApp opened the right chat, so I did nothing. "
                     "Check that WhatsApp is signed in and try again.")


def _paste(auto, window, box, text: str) -> None:
    """Put `text` in the message box. The clipboard is used, so that any language and
    line breaks arrive as written, and is put back afterwards."""
    try:
        before = auto.GetClipboardText()
    except Exception:
        before = None
    try:
        window.SetActive()
        box.Click(simulateMove=False)
        time.sleep(0.2)
        auto.SendKeys("{Ctrl}a{Delete}", waitTime=0.1)
        auto.SetClipboardText(text)
        auto.SendKeys("{Ctrl}v", waitTime=0.3)
    finally:
        if before is not None:
            try:
                auto.SetClipboardText(before)
            except Exception:
                pass


def _guarded(work):
    if not installed():
        raise ValueError("WhatsApp is not installed on this PC. Get it from the Microsoft Store and sign in.")
    if not _busy.acquire(blocking=False):
        raise ValueError("WhatsApp is busy with the last request. Try again in a moment.")
    try:
        auto = _auto()
        with auto.UIAutomationInitializerInThread():
            return work(auto)
    finally:
        _busy.release()


def _after_call(clear: bool) -> None:
    """After the call button: press the second "Call" some versions ask for, then empty the
    search box the name was typed in. Runs on its own once call() has answered."""
    if not _busy.acquire(timeout=5):
        return
    try:
        auto = _auto()
        with auto.UIAutomationInitializerInThread():
            window = _window(auto)
            end = time.time() + 2.0
            while window and time.time() < end:
                time.sleep(0.15)
                again = _look(window, ("Call", "Start call", "Start voice call", "Start video call"))["button"]
                if again:
                    _press(again)
                    break
            if window and clear:
                _clear_search(auto, window)
    except Exception:
        pass
    finally:
        _busy.release()


def message(number: str, text: str, name: str = "") -> str:
    """Send `text` to this number, or with no number to the chat with this WhatsApp name.
    Returns a sentence for the user."""
    text = text.strip()
    if not text:
        raise ValueError("The message is empty.")
    if len(text) > MAX_TEXT:
        raise ValueError("That message is too long to send in one go.")

    def work(auto):
        if number:
            window, see = _open_number(auto, number, text, ("Send",))
        else:
            window, see = _open_name(auto, name, ())
            _paste(auto, window, see["box"], text)
            time.sleep(0.4)
            see = _look(window, ("Send",))
            if not (see["box"] and see["chat"].lower() == " ".join(name.split()).lower()
                    and _same(_text(see["box"]), text) and see["button"]):
                raise ValueError("I could not type the message into the right chat, so I sent nothing. Check WhatsApp.")
        _press(see["button"])
        # sent when the box no longer holds the text
        end = time.time() + 6
        while time.time() < end:
            time.sleep(0.4)
            box = _look(window)["box"]
            if box is None or not _same(_text(box), text):
                if not number:
                    _clear_search(auto, window)      # the name typed to find the chat
                return "Sent on WhatsApp."
        raise ValueError("I pressed Send but the message is still in the box. Check WhatsApp.")

    return _guarded(work)


def call(number: str, video: bool = False, name: str = "") -> str:
    """Start a voice or video call to this number, or with no number to the chat with
    this WhatsApp name. Returns a sentence for the user."""
    wanted = ("Video call",) if video else ("Voice call",)

    def work(auto):
        left = ""
        if number:
            # The marker only proves which chat is open. It is removed again before calling.
            marker = "vision-" + secrets.token_hex(3)
            window, see = _open_number(auto, number, marker, wanted)
            try:
                window.SetActive()
                see["box"].Click(simulateMove=False)
                auto.SendKeys("{Ctrl}a{Delete}", waitTime=0.2)
                box = _look(window)["box"]
                if box is not None and _same(_text(box), marker):
                    left = marker
            except Exception:
                left = marker
            see = _look(window, wanted)
        else:
            window, see = _open_name(auto, name, wanted)
        if not see["button"]:
            raise ValueError("I could not find the call button in that chat. Check WhatsApp.")
        _press(see["button"])
        # The call is on its way: the user is told now, and the tidying up is done behind.
        threading.Thread(target=_after_call, args=(not number,), daemon=True).start()
        kind = "video call" if video else "call"
        note = f' The word "{left}" is left unsent in the message box; delete it.' if left else ""
        return f"The WhatsApp {kind} has started. Speak through this PC's microphone.{note}"

    return _guarded(work)
