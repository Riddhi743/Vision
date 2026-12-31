"""
The window of an installed app, shown in VISION's preview panel.

A desktop app cannot run inside a web page, so the panel shows a live picture of the app's
real window and passes on what the user does to it.

Clicks, scrolling and keys are done with the real mouse and keyboard, because that is the
only kind every app obeys (Spotify, for one, ignores anything else). An app only takes
those while it is in front, so it is "held": see "Holding an app awake" further down. The picture needs the window to be open, not minimised, and for Store apps (Calculator,
Settings) on the screen.

Nothing here reads what is inside a window: it only copies its picture.
Windows only.
"""
import base64
import ctypes
import atexit
import io
import json
import os
import threading
import time
import zlib
from ctypes import wintypes as wt

WINDOWS = os.name == "nt"
if WINDOWS:
    _u = ctypes.windll.user32
    _g = ctypes.windll.gdi32
    _k = ctypes.windll.kernel32
    _EnumProc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    _u.SendMessageTimeoutW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM, wt.UINT, wt.UINT, ctypes.c_void_p]
    _u.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
    _u.GetWindowLongPtrW.restype = ctypes.c_ssize_t
    _u.GetWindowLongPtrW.argtypes = [wt.HWND, ctypes.c_int]
    _u.SetWindowLongPtrW.restype = ctypes.c_ssize_t
    _u.SetWindowLongPtrW.argtypes = [wt.HWND, ctypes.c_int, ctypes.c_ssize_t]
    _u.GetAncestor.restype = wt.HWND
    _u.ChildWindowFromPointEx.restype = wt.HWND
    _u.ChildWindowFromPointEx.argtypes = [wt.HWND, wt.POINT, wt.UINT]
    _u.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT]

MOST = 1600                    # widest picture sent to the panel; bigger windows are scaled down
SKIP_CLASSES = {"Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow",
                "XamlExplorerHostIslandWindow", "TopLevelWindowForOverflowXamlIsland"}

_lock = threading.Lock()
_state = {"hwnd": 0, "stamp": 0, "seen": None, "jpeg": b"", "width": 0, "height": 0, "scale": 1.0, "title": ""}


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [("biSize", wt.DWORD), ("biWidth", wt.LONG), ("biHeight", wt.LONG), ("biPlanes", wt.WORD),
                ("biBitCount", wt.WORD), ("biCompression", wt.DWORD), ("biSizeImage", wt.DWORD),
                ("biXPelsPerMeter", wt.LONG), ("biYPelsPerMeter", wt.LONG), ("biClrUsed", wt.DWORD),
                ("biClrImportant", wt.DWORD)]


def _aware():
    """Measure in real pixels on this thread, whatever the display scaling is."""
    try:
        _u.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    except Exception:
        pass


def _text(hwnd) -> str:
    buf = ctypes.create_unicode_buffer(300)
    _u.GetWindowTextW(hwnd, buf, 300)
    return buf.value


def _class(hwnd) -> str:
    buf = ctypes.create_unicode_buffer(120)
    _u.GetClassNameW(hwnd, buf, 120)
    return buf.value


def _rect(hwnd):
    r = wt.RECT()
    _u.GetWindowRect(hwnd, ctypes.byref(r))
    return r


def windows() -> list[dict]:
    """The app windows that are open, front one first: {"id", "title"}. VISION's own
    hidden browser and the desktop itself are left out."""
    if not WINDOWS:
        return []
    _aware()
    found = []

    def each(hwnd, _):
        if not _u.IsWindowVisible(hwnd) or _class(hwnd) in SKIP_CLASSES:
            return True
        title = _text(hwnd)
        if not title or _u.GetWindowLongPtrW(hwnd, -20) & 0x80:      # no name, or a tool window
            return True
        cloaked = wt.DWORD()
        ctypes.windll.dwmapi.DwmGetWindowAttribute(hwnd, 14, ctypes.byref(cloaked), 4)
        r = _rect(hwnd)
        if cloaked.value or (r.left <= -2900 and not _u.IsIconic(hwnd)):   # hidden by Windows, or VISION's browser
            return True
        found.append({"id": int(hwnd), "title": title[:120]})
        return True

    _u.EnumWindows(_EnumProc(each), 0)
    return found


def front() -> int:
    return int(_u.GetForegroundWindow() or 0) if WINDOWS else 0


def to_front(hwnd: int) -> bool:
    """Bring a window to the front. True when it is the front window afterwards."""
    if not WINDOWS or not _u.IsWindow(hwnd):
        return False
    if _u.IsIconic(hwnd):
        _u.ShowWindow(hwnd, 9)                       # restore
    if _u.GetForegroundWindow() == hwnd:
        return True
    # Windows only lets the front app hand the front over, so join its input queue for a moment.
    here = _k.GetCurrentThreadId()
    there = _u.GetWindowThreadProcessId(_u.GetForegroundWindow(), None)
    joined = there and there != here and _u.AttachThreadInput(here, there, True)
    try:
        _u.BringWindowToTop(hwnd)
        _u.SetForegroundWindow(hwnd)
    finally:
        if joined:
            _u.AttachThreadInput(here, there, False)
    if _u.GetForegroundWindow() != hwnd:             # refused: a tap of Alt lifts the rule
        _u.keybd_event(0x12, 0, 0, 0)
        _u.keybd_event(0x12, 0, 2, 0)
        _u.SetForegroundWindow(hwnd)
    return _u.GetForegroundWindow() == hwnd


def attach(hwnd: int, behind: int = 0) -> dict:
    """Show this window in the panel. With `behind`, the real window is put behind that one
    (VISION's own), so it does not cover the screen the user is looking at."""
    if not WINDOWS or not _u.IsWindow(hwnd):
        raise ValueError("That window is not open any more.")
    _aware()
    if _held["hwnd"] and _held["hwnd"] != hwnd:
        release()                                    # another app was being held: put it back first
    if _u.IsIconic(hwnd):
        _u.ShowWindow(hwnd, 4)                       # a minimised window has no picture: show, not activate
    with _lock:
        _state.update(hwnd=int(hwnd), seen=None, jpeg=b"", title=_text(hwnd))
    if behind and behind != hwnd and _u.IsWindow(behind):
        to_front(behind)
    return screen()


def resize(width: int, height: int) -> None:
    """Make the real window this size (the screen chosen in the panel), so the app lays itself
    out for it. It is kept on the monitor: a size too big for it is shrunk in the same shape.
    An app that has a smallest size of its own stops there."""
    hwnd = _state["hwnd"]
    if not hwnd or not _u.IsWindow(hwnd):
        raise ValueError("That window is not open any more.")
    if _u.IsIconic(hwnd) or _u.IsZoomed(hwnd):
        _u.ShowWindow(hwnd, 4)                       # out of minimised or full size, without coming forward
    area = wt.RECT()
    _u.SystemParametersInfoW(0x0030, 0, ctypes.byref(area), 0)           # the desktop without the taskbar
    room_w, room_h = area.right - area.left, area.bottom - area.top
    fit = min(1.0, room_w / max(1, width), room_h / max(1, height))
    width, height = max(200, round(width * fit)), max(200, round(height * fit))
    r = _rect(hwnd)
    left = max(area.left, min(r.left, area.right - width))
    top = max(area.top, min(r.top, area.bottom - height))
    _u.SetWindowPos(hwnd, None, left, top, width, height, 0x0014)        # keep its place in the pile, do not activate


def detach() -> None:
    release()
    with _lock:
        _state.update(hwnd=0, seen=None, jpeg=b"")


def _capture() -> None:
    """Copy the picture of the attached window. Called with the lock held."""
    from PIL import Image
    hwnd = _state["hwnd"]
    if not hwnd or not _u.IsWindow(hwnd):
        _state.update(hwnd=0, jpeg=b"")
        return
    if _u.IsIconic(hwnd):
        return                                       # minimised by the user: keep the last picture
    r = _rect(hwnd)
    width, height = r.right - r.left, r.bottom - r.top
    if width < 8 or height < 8:
        return
    wdc = _u.GetWindowDC(hwnd)
    mdc = _g.CreateCompatibleDC(wdc)
    bmp = _g.CreateCompatibleBitmap(wdc, width, height)
    old = _g.SelectObject(mdc, bmp)
    try:
        _u.PrintWindow(hwnd, mdc, 2)                 # 2: the whole content, also when it is covered
        info = BITMAPINFOHEADER(ctypes.sizeof(BITMAPINFOHEADER), width, -height, 1, 32, 0, 0, 0, 0, 0, 0)
        raw = ctypes.create_string_buffer(width * height * 4)
        _g.GetDIBits(mdc, bmp, 0, height, raw, ctypes.byref(info), 0)
    finally:
        _g.SelectObject(mdc, old)
        _g.DeleteObject(bmp)
        _g.DeleteDC(mdc)
        _u.ReleaseDC(hwnd, wdc)
    seen = (width, height, zlib.crc32(raw))
    _state["title"] = _text(hwnd)
    if seen == _state["seen"]:
        return
    image = Image.frombuffer("RGB", (width, height), raw, "raw", "BGRX", 0, 1)
    scale = min(1.0, MOST / width)
    if scale < 1:
        image = image.resize((round(width * scale), round(height * scale)), Image.BILINEAR, reducing_gap=1.5)
    out = io.BytesIO()
    image.save(out, "JPEG", quality=70)
    _state.update(seen=seen, jpeg=out.getvalue(), width=image.width, height=image.height, scale=scale,
                  stamp=_state["stamp"] + 1)


def frame(have: int = 0, wait: float = 2.0):
    """The next picture of the window, as soon as there is one newer than `have`: (stamp, jpeg),
    or None when nothing changed in `wait` seconds. The panel asks for these one after another,
    which makes the picture a live one while the app is held."""
    if not WINDOWS:
        return None
    _aware()
    until = time.monotonic() + wait
    while True:
        _held["asked"] = time.monotonic()
        with _lock:
            hwnd = _state["hwnd"]
            if hwnd:
                try:
                    _capture()
                except Exception:
                    pass
            if _state["hwnd"] and _state["jpeg"] and _state["stamp"] != have:
                return _state["stamp"], _state["jpeg"]
        if not hwnd or time.monotonic() >= until:
            return None
        time.sleep(0.03 if _held["hwnd"] == hwnd else 0.12)      # a held app redraws all the time


def screen(have: int = 0) -> dict:
    """What the preview panel shows: the same shape as the browser agent's screen."""
    if not WINDOWS:
        return {"open": False, "busy": False, "hidden": True, "stamp": 0, "width": 0, "height": 0, "title": "", "url": ""}
    _aware()
    _held["asked"] = time.monotonic()                # someone is looking: a held app stays held
    with _lock:
        if _state["hwnd"]:
            try:
                _capture()
            except Exception:
                pass
        s = dict(_state)
    out = {"open": bool(s["hwnd"]), "busy": False, "hidden": True, "stamp": s["stamp"], "width": s["width"],
           "height": s["height"], "title": s["title"], "url": "", "id": s["hwnd"]}
    if out["open"] and s["jpeg"] and s["stamp"] != have:
        out["image"] = "data:image/jpeg;base64," + base64.b64encode(s["jpeg"]).decode()
    return out


# ---------------------------------------------------------------------------
# Passing on what the user does
# ---------------------------------------------------------------------------

KEYS = {"Enter": 0x0D, "Tab": 0x09, "Backspace": 0x08, "Delete": 0x2E, "Escape": 0x1B, "Home": 0x24, "End": 0x23,
        "PageUp": 0x21, "PageDown": 0x22, "ArrowUp": 0x26, "ArrowDown": 0x28, "ArrowLeft": 0x25, "ArrowRight": 0x27,
        "Space": 0x20}
HELD = {"Control": 0x11, "Shift": 0x10, "Alt": 0x12}
_input = threading.Lock()      # one real click or key at a time


# ---- Holding an app awake: in front, unseen, and letting the mouse through -----------
#
# An app only obeys a real click while it is in front, and many (Spotify among them) only
# redraw while they are. So from the user's first click on the picture until their pointer
# leaves it, the app is "held": made see-through, brought to the front and told to let the
# mouse through to VISION, which is what the user still sees. While it is held its picture
# is live, a click takes a few hundredths of a second, and the keyboard goes straight to
# the app. When it is let go it returns behind VISION's window and is made solid again.

HELD_FILE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "held_window.json")
_held = {"hwnd": 0, "mine": 0, "style": 0, "layered": False, "was": None, "asked": 0.0}


def _solid(hwnd: int, style: int, layered: bool, was) -> None:
    if not _u.IsWindow(hwnd):
        return
    if layered and was:
        _u.SetLayeredWindowAttributes(hwnd, was[0], was[1], was[2])
    else:
        _u.SetLayeredWindowAttributes(hwnd, 0, 255, 0x2)
    _u.SetWindowLongPtrW(hwnd, -20, style)


def _hold(hwnd: int) -> None:
    """Hold this app (see above). Called with _input held."""
    if _held["hwnd"] and _held["hwnd"] != hwnd:
        _let_go()
    _held["asked"] = time.monotonic()
    if _held["hwnd"] == hwnd:
        if _u.GetForegroundWindow() != hwnd:         # the user's click brought VISION forward again
            _held["mine"] = _u.GetForegroundWindow() or _held["mine"]
            to_front(hwnd)
        return
    mine = _u.GetForegroundWindow()
    if not mine or mine == hwnd:
        return                                       # it is the front window already: nothing to hide
    style = _u.GetWindowLongPtrW(hwnd, -20)
    was = (wt.DWORD(), ctypes.c_ubyte(255), wt.DWORD())
    layered = bool(style & 0x80000) and bool(_u.GetLayeredWindowAttributes(
        hwnd, ctypes.byref(was[0]), ctypes.byref(was[1]), ctypes.byref(was[2])))
    try:                                             # remembered on disk, so a restart can undo it
        with open(HELD_FILE, "w", encoding="utf-8") as f:
            json.dump({"hwnd": hwnd, "style": style}, f)
    except OSError:
        pass
    _u.SetWindowLongPtrW(hwnd, -20, style | 0x80000 | 0x20)      # layered, and the mouse goes through
    if not _u.SetLayeredWindowAttributes(hwnd, 0, 1, 0x2):       # 1 of 255: there, but not seen
        _u.SetWindowLongPtrW(hwnd, -20, style)
        raise ValueError('This app cannot be worked from here. Use "Show the real window".')
    _held.update(hwnd=hwnd, mine=mine, style=style, layered=layered, was=was)
    if not to_front(hwnd):
        _let_go()
        raise ValueError('Windows did not let VISION reach the app. Use "Show the real window".')
    threading.Thread(target=_watch, args=(hwnd,), daemon=True).start()


def _let_go(front: bool = True) -> None:
    """Put the held app back behind VISION and make it solid. Called with _input held."""
    hwnd = _held["hwnd"]
    if not hwnd:
        return
    if front and _held["mine"] and _u.GetForegroundWindow() == hwnd:
        to_front(_held["mine"])
        time.sleep(0.03)
    _solid(hwnd, _held["style"], _held["layered"], _held["was"])
    _held.update(hwnd=0, mine=0, was=None)
    try:
        os.remove(HELD_FILE)
    except OSError:
        pass


def release() -> None:
    """The user's pointer left the picture, or the panel closed."""
    if WINDOWS:
        with _input:
            _let_go()


def _watch(hwnd: int) -> None:
    """Let a held app go on its own when nobody is looking at it any more: the panel has
    stopped asking for its picture, the app closed, or the user went to another window."""
    away = 0
    while True:
        time.sleep(0.4)
        with _input:
            if _held["hwnd"] != hwnd:
                return
            away = away + 1 if _u.GetForegroundWindow() != hwnd else 0
            if not _u.IsWindow(hwnd) or time.monotonic() - _held["asked"] > 2.5 or away >= 2:
                _let_go(front=away < 2)
                return


def _undo_last_run() -> None:
    """If VISION stopped while it held an app, that app is still see-through: undo it."""
    try:
        with open(HELD_FILE, encoding="utf-8") as f:
            left = json.load(f)
        os.remove(HELD_FILE)
        _solid(int(left["hwnd"]), int(left["style"]), False, None)
    except (OSError, ValueError, KeyError):
        pass


def _on_app(hwnd: int, do, x: int = None, y: int = None) -> None:
    """Do something with the real mouse or keyboard on the held app. With x and y the mouse
    is put there for it and returned to where the user's hand has it."""
    with _input:
        _hold(hwnd)
        if x is None:
            do()
            return
        spot = wt.POINT()
        _u.GetCursorPos(ctypes.byref(spot))
        solid_for_click = _held["hwnd"] == hwnd
        if solid_for_click:
            _u.SetWindowLongPtrW(hwnd, -20, _held["style"] | 0x80000)        # takes the mouse for a moment
        try:
            _u.SetCursorPos(x, y)
            time.sleep(0.012)
            do()
            time.sleep(0.03)                         # the click is in the app's queue before the pointer leaves
        finally:
            _u.SetCursorPos(spot.x, spot.y)
            if solid_for_click and _held["hwnd"] == hwnd:
                _u.SetWindowLongPtrW(hwnd, -20, _held["style"] | 0x80000 | 0x20)


def _press(vk: int, up: bool = False) -> None:
    _u.keybd_event(vk, 0, 2 if up else 0, 0)


def _type(text: str) -> None:
    """Type text as it is, whatever the keyboard layout."""
    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [("wVk", wt.WORD), ("wScan", wt.WORD), ("dwFlags", wt.DWORD), ("time", wt.DWORD),
                    ("dwExtraInfo", ctypes.c_void_p), ("pad", ctypes.c_ubyte * 8)]

    class INPUT(ctypes.Structure):
        _fields_ = [("type", wt.DWORD), ("ki", KEYBDINPUT)]

    for ch in text:
        if ch == "\n":
            _press(0x0D)
            _press(0x0D, True)
            continue
        code = ch.encode("utf-16-le")
        for i in range(0, len(code), 2):             # a character outside the basic set is two units
            unit = int.from_bytes(code[i:i + 2], "little")
            for flags in (0x0004, 0x0004 | 0x0002):  # unicode key down, then up
                item = INPUT(type=1, ki=KEYBDINPUT(0, unit, flags, 0, None))
                _u.SendInput(1, ctypes.byref(item), ctypes.sizeof(INPUT))


def control(action: dict) -> dict:
    """One thing the user did on the picture in the preview panel."""
    if not WINDOWS:
        raise ValueError("This only works on Windows.")
    _aware()
    kind = action.get("kind")
    if kind == "release":
        release()
        return screen(_state["stamp"])
    hwnd = _state["hwnd"]
    if not hwnd or not _u.IsWindow(hwnd):
        raise ValueError("That window is not open any more.")
    if kind == "window":
        release()
        to_front(hwnd)
        return screen()
    if kind == "size":
        resize(int(action.get("width") or 0), int(action.get("height") or 0))
        time.sleep(0.25)                             # the app lays itself out again
        return screen()
    if _u.IsIconic(hwnd):
        _u.ShowWindow(hwnd, 4)
    scale = _state["scale"] or 1.0
    r = _rect(hwnd)
    sx = r.left + round(float(action.get("x") or 0) / scale)
    sy = r.top + round(float(action.get("y") or 0) / scale)
    if kind in ("click", "scroll") and not _on_screen(sx, sy):
        raise ValueError('That part of the app is off the screen. Use "Show the real window" and move it.')
    # Apps built on Chromium (Spotify, VS Code, Discord, ...) take a click as a message once
    # they are held in front: no need to move the pointer at all, which is quicker.
    by_message = _class(hwnd).startswith("Chrome_WidgetWin")
    p = wt.POINT(sx, sy)
    _u.ScreenToClient(hwnd, ctypes.byref(p))
    where = ((p.y & 0xFFFF) << 16) | (p.x & 0xFFFF)
    if kind == "move":
        # The pointer moving over the picture: lights up what is under it. Only for a held app
        # that takes messages; it is never a reason to wake an app.
        if by_message and _held["hwnd"] == hwnd and _u.GetForegroundWindow() == hwnd:
            _u.PostMessageW(hwnd, 0x0200, 0, where)
        return {"open": True}
    if kind == "click":
        def click():
            for _ in range(2 if action.get("double") else 1):
                _u.mouse_event(0x0002, 0, 0, 0, 0)   # left button down, up
                _u.mouse_event(0x0004, 0, 0, 0, 0)

        def message_click():
            _u.PostMessageW(hwnd, 0x0200, 0, where)  # move, press, let go
            _u.PostMessageW(hwnd, 0x0201, 0x0001, where)
            _u.PostMessageW(hwnd, 0x0202, 0, where)
            if action.get("double"):
                _u.PostMessageW(hwnd, 0x0203, 0x0001, where)
                _u.PostMessageW(hwnd, 0x0202, 0, where)
        if by_message:
            _on_app(hwnd, message_click)
        else:
            _on_app(hwnd, click, sx, sy)
    elif kind == "scroll":
        turn = int(-max(-3000.0, min(3000.0, float(action.get("dy") or 0))) * 1.2)
        # The wheel is always the real one: no app tested took it as a message.
        _on_app(hwnd, lambda: _u.mouse_event(0x0800, 0, 0, turn, 0), sx, sy)
    elif kind == "type":
        text = str(action.get("text") or "")[:2000]
        _on_app(hwnd, lambda: _type(text))
    elif kind == "key":
        parts = str(action.get("key") or "").split("+")
        name, held = parts[-1], [HELD[m] for m in parts[:-1] if m in HELD]
        vk = KEYS.get(name) or (ord(name.upper()) if len(name) == 1 and name.isalnum() else 0)
        if not vk or len(held) != len(parts) - 1:
            raise ValueError("That key cannot be sent.")

        def press():
            for m in held:
                _press(m)
            _press(vk)
            _press(vk, True)
            for m in reversed(held):
                _press(m, True)
        _on_app(hwnd, press)
    elif kind == "refresh":
        _on_app(hwnd, lambda: None)                  # held, it redraws; the panel's next looks show it
    elif kind != "open":
        raise ValueError("That cannot be done on an app window.")
    return screen(_state["stamp"])                   # the picture itself comes through frame()


def _on_screen(x: int, y: int) -> bool:
    left, top = _u.GetSystemMetrics(76), _u.GetSystemMetrics(77)          # the whole desktop, all monitors
    return left <= x < left + _u.GetSystemMetrics(78) and top <= y < top + _u.GetSystemMetrics(79)


if WINDOWS:
    _undo_last_run()
    atexit.register(lambda: _let_go(front=False))
