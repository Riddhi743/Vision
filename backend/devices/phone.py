"""Phone calls through the user's own mobile, using Windows Phone Link.

Phone Link places calls on a phone that is paired with this PC over Bluetooth. This
module does three things:

    status()   is Phone Link installed, and is a phone paired and connected right now?
    resolve()  turn "Rahul" or "98765 43210" into a name and a number
    call()     hand the number to Phone Link, which opens its dialer on that number

There is no public way to press Phone Link's call button from outside, so the last step
(pressing Call) may be left to the user; see call().

Contacts live in contacts.json in the backend folder: {"Rahul": "+919876543210", ...}.
Checking Bluetooth takes Windows several seconds, so it is done in the background and
status() returns the latest result at once.
"""
import json
import os
import re
import subprocess
import threading
import time

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))    # the backend folder
CONTACTS_FILE = os.path.join(HERE, "contacts.json")
PHONE_LINK = "Microsoft.YourPhone_8wekyb3d8bbwe"
REFRESH = 20                   # seconds between Bluetooth checks

# A paired device is a phone when its Bluetooth "class of device" has major class 2.
STATUS_PS = r"""
$ErrorActionPreference = 'SilentlyContinue'
$phones = @(Get-PnpDevice -Class Bluetooth | Where-Object { $_.InstanceId -like 'BTHENUM\DEV_*' } | ForEach-Object {
  $cod = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{2BD67D8B-8BEB-48D5-87E0-6CDA3428040A} 10').Data
  if ($cod -ne $null -and ((($cod -shr 8) -band 0x1F) -eq 2)) {
    $on = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{83DA6326-97A6-4088-9453-A1923F573B29} 15').Data
    @{ name = $_.FriendlyName; connected = [bool]$on }
  }
})
@{ app = [bool](Get-AppxPackage -Name Microsoft.YourPhone); phones = $phones } | ConvertTo-Json -Compress -Depth 3
"""

# Opens a tel: link in Phone Link itself, so Windows does not ask which app to use.
CALL_PS = r"""
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.System.Launcher, Windows.System, ContentType = WindowsRuntime]
$options = [Windows.System.LauncherOptions, Windows.System, ContentType = WindowsRuntime]::new()
$options.TargetApplicationPackageFamilyName = '__APP__'
$op = [Windows.System.Launcher]::LaunchUriAsync([Uri]'__URI__', $options)
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
$task = $asTask.MakeGenericMethod([bool]).Invoke($null, @($op))
$null = $task.Wait(8000)
if ($task.Result) { 'opened' } else { 'refused' }
"""

_state = {"checked": 0.0, "app": None, "phones": [], "error": None}
_lock = threading.Lock()
_checker = None


def _powershell(script: str, timeout: int = 60) -> str:
    done = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
        capture_output=True, text=True, timeout=timeout,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return done.stdout.strip()


def _check_forever():
    while True:
        try:
            found = json.loads(_powershell(STATUS_PS) or "{}")
            phones = found.get("phones") or []
            if isinstance(phones, dict):            # one phone comes back as an object
                phones = [phones]
            with _lock:
                _state.update(checked=time.time(), app=bool(found.get("app")), phones=phones, error=None)
        except Exception as e:
            with _lock:
                _state.update(checked=time.time(), error=str(e)[:200])
        time.sleep(REFRESH)


def status() -> dict:
    """Latest known state. "ready" means a call can be started now."""
    global _checker
    if os.name != "nt":
        return {"checked": True, "app": False, "phones": [], "ready": False,
                "message": "Calling needs Windows and the Phone Link app."}
    if _checker is None:
        _checker = threading.Thread(target=_check_forever, daemon=True)
        _checker.start()
    with _lock:
        state = dict(_state)
    connected = [p["name"] for p in state["phones"] if p.get("connected")]
    if not state["checked"]:
        message = "Checking for your phone."
    elif state["error"]:
        message = "Could not check Bluetooth on this PC."
    elif not state["app"]:
        message = "The Phone Link app is not installed."
    elif connected:
        message = f"{connected[0]} is connected."
    elif state["phones"]:
        message = f"{state['phones'][0]['name']} is paired but not connected. Turn on Bluetooth on the phone."
    else:
        message = "No phone is paired with this PC. Pair it in Phone Link, under Calls."
    return {"checked": bool(state["checked"]), "app": bool(state["app"]), "phones": state["phones"],
            "ready": bool(state["app"] and connected), "message": message}


# ---------------------------------------------------------------------------
# Contacts
# ---------------------------------------------------------------------------

def contacts() -> dict[str, str]:
    try:
        with open(CONTACTS_FILE, encoding="utf-8") as f:
            data = json.load(f)
        return {str(k): str(v) for k, v in data.items()} if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def clean_number(text: str) -> str:
    """Keep the digits and a leading +. Raises ValueError if it is not a phone number."""
    text = text.strip()
    digits = re.sub(r"\D", "", text)
    if not 3 <= len(digits) <= 15:
        raise ValueError("That does not look like a phone number.")
    return ("+" if text.startswith("+") else "") + digits


def save_contact(name: str, number: str) -> dict[str, str]:
    name = " ".join(name.split())
    if not name:
        raise ValueError("Give the contact a name.")
    book = contacts()
    book[name] = clean_number(number)
    with open(CONTACTS_FILE, "w", encoding="utf-8") as f:
        json.dump(book, f, ensure_ascii=False, indent=2)
    return book


def remove_contact(name: str) -> dict[str, str]:
    book = contacts()
    book.pop(name, None)
    with open(CONTACTS_FILE, "w", encoding="utf-8") as f:
        json.dump(book, f, ensure_ascii=False, indent=2)
    return book


def resolve(who: str) -> dict:
    """ "Rahul", "my mom" or "98765 43210" -> {"name", "number"}. Raises ValueError if unknown
    or if more than one contact matches."""
    who = re.sub(r"[.?!,]+$", "", who.strip())
    who = re.sub(r"^(to|up|my)\s+", "", who, flags=re.I).strip()
    if not who:
        raise ValueError("Who should I call?")
    if len(re.sub(r"\D", "", who)) >= 7 and not re.search(r"[a-zA-Z]{3,}", who):
        return {"name": "", "number": clean_number(who)}
    book = contacts()
    key = who.lower()
    exact = [n for n in book if n.lower() == key]
    close = exact or [n for n in book if key in n.lower() or n.lower() in key]
    if len(close) == 1:
        return {"name": close[0], "number": book[close[0]]}
    if len(close) > 1:
        raise ValueError(f"More than one contact matches {who}: {', '.join(close)}. Say the full name.")
    raise ValueError(f"I do not have a number for {who}. Add them under Phone on the left, or say the number.")


# ---------------------------------------------------------------------------
# Calling
# ---------------------------------------------------------------------------

def call(number: str) -> str:
    """Open Phone Link's dialer on this number. Returns a sentence for the user.

    Phone Link decides what happens next: it shows the number ready to dial, and the
    user presses Call there. Nothing is dialled without the phone being connected.
    """
    number = clean_number(number)
    state = status()
    if not state["ready"]:
        raise ValueError(state["message"])
    uri = "tel:" + number
    opened = False
    try:
        script = CALL_PS.replace("__APP__", PHONE_LINK).replace("__URI__", uri)
        opened = _powershell(script, timeout=20).endswith("opened")
    except Exception:
        opened = False
    if not opened:
        os.startfile(uri)               # let Windows pick the app registered for tel: links
    return "Phone Link is open on that number. Press Call there if it has not started dialling."
