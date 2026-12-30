"""Copy a live web page as a static snapshot, without the model.

The page is opened in a hidden browser, so sites that draw themselves with
JavaScript come out complete. The copy is made to stand on its own as far as
its look goes:

- every style sheet is written into the page, with the addresses inside it made
  absolute, so nothing depends on the original site's CSS still being there;
- the fonts the page actually used are embedded. Browsers refuse fonts from
  another site unless that site allows it, so without this the copy shows the
  wrong typeface and empty boxes where the icons were;
- pictures that load late are made to load, and their final address is kept;
- parts drawn inside web components, canvases, form fields and embedded frames
  keep their content or at least their size;
- cookie banners and other pop-overs are taken off.

Scripts are removed, and a <base> tag points pictures and links back at the
original site. The result is one HTML document that can be shown or edited
straight away.

The hidden browser is started once and kept, and is only ever touched from one
worker thread (Playwright's sync API is tied to the thread that started it).
"""
import base64
import re
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urljoin, urlparse

_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="site-clone")
_pw = None
_browser = None
_recent: dict = {}             # address -> (when, result); asking again soon is instant

OPEN_TIMEOUT = 15_000          # ms to reach the page
LOAD_TIMEOUT = 4_000           # ms more for the page to finish loading
QUIET_TIMEOUT = 700            # ms to wait for late requests after scrolling
KEEP_SECONDS = 300             # how long a copy is remembered
FONT_BYTES = 700_000           # largest single font embedded
FONTS_TOTAL = 5_000_000        # all embedded fonts together
SHEET_BYTES = 3_000_000        # largest single style sheet written in
# Never needed for how a page looks, and often slow: left unloaded.
SKIP = re.compile(r"google-analytics|googletagmanager|doubleclick|googlesyndication|facebook\.net|"
                  r"connect\.facebook|hotjar|clarity\.ms|segment\.(io|com)|mixpanel|amplitude|"
                  r"intercom|adservice|criteo|taboola|outbrain|sentry\.io|newrelic|optimizely", re.I)
FONT_TYPES = {"woff2": "font/woff2", "woff": "font/woff", "ttf": "font/ttf", "otf": "font/otf",
              "eot": "application/vnd.ms-fontobject"}
CSS_URL = re.compile(r"url\(\s*(?:\"([^\"]*)\"|'([^']*)'|([^)\s]*))\s*\)", re.I)
CSS_IMPORT = re.compile(r"@import\s+(?:url\(\s*)?[\"']?([^\"')\s;]+)[\"']?\s*\)?([^;]*);", re.I)

SUFFIXES = ("com|in|org|net|io|co|ai|app|dev|me|shop|store|xyz|tech|site|online|info|"
            "edu|gov|uk|us|ca|au|de|fr|jp|tv|gg|so|to|page|blog|design|studio|agency")
# Spoken addresses arrive as "swiggy dot com".
SPOKEN_DOT = re.compile(rf"\s+dot\s+(?=(?:{SUFFIXES})\b)", re.I)
ADDRESS = re.compile(
    rf"https?://[^\s\"'<>]+|\b(?:[a-z0-9-]+\.)+(?:{SUFFIXES})\b(?:/[^\s\"'<>]*)?", re.I)

# Runs inside the page after loading: walks down it so late pictures load, waits for
# them, and returns to the top.
SCROLL = """
async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const step = Math.max(400, window.innerHeight * 0.9);
  for (let y = 0, n = 0; n < 24; n++, y += step) {
    window.scrollTo(0, y);
    await wait(40);
    if (y + window.innerHeight >= document.documentElement.scrollHeight) break;
  }
  // give pictures that just started loading a moment to arrive
  const late = [...document.images].filter(i => !i.complete && i.getBoundingClientRect().width > 0);
  await Promise.race([
    Promise.all(late.map(i => new Promise(r => { i.addEventListener('load', r); i.addEventListener('error', r); }))),
    wait(1000),
  ]);
  window.scrollTo(0, 0);
  await wait(80);
  try { await Promise.race([document.fonts.ready, wait(400)]); } catch (e) {}
}
"""

# Runs inside the page. The style sheets it links to, in order.
SHEETS = """
() => [...document.querySelectorAll('link[rel~="stylesheet"]')]
  .filter(l => l.href && !l.disabled)
  .map(l => l.href)
"""

# Runs inside the page. Numbers the drawings that cannot be read back (3D scenes come
# back empty, ones drawn from another site's pictures are refused) so that they can be
# photographed instead. Returns how many there are.
UNREADABLE = """
() => {
  let n = 0;
  const probe = document.createElement('canvas');
  probe.width = probe.height = 16;
  const pen = probe.getContext('2d', { willReadFrequently: true });
  for (const c of document.querySelectorAll('canvas')) {
    const box = c.getBoundingClientRect();
    if (box.width < 40 || box.height < 40 || c.width < 2) continue;
    let empty = true;
    try {
      pen.clearRect(0, 0, 16, 16);
      pen.drawImage(c, 0, 0, 16, 16);
      empty = !pen.getImageData(0, 0, 16, 16).data.some(v => v);
    } catch (e) {}
    if (empty) c.setAttribute('data-vision-shot', String(n++));
  }
  return n;
}
"""
HIDE_REST = "*{visibility:hidden!important}canvas[data-vision-shot]{visibility:visible!important}"
SHOTS = 4                      # most drawings photographed on one page

# Runs inside the page. Turns the live page into a static document. `given.shots` maps
# a numbered drawing to its photograph. `given.sheets` maps
# a style sheet's address to its text; `given.fonts` maps a font's address to it as data.
SNAPSHOT = """
async (given) => {
  const all = (root, pick) => [...root.querySelectorAll(pick)];
  // 3D drawings can only be read in the same frame they were drawn in: read them all
  // straight after the page's own drawing for this frame.
  await new Promise(r => requestAnimationFrame(r));
  const drawn = new Map();
  (function read(node) {
    for (const e of node.querySelectorAll('*')) {
      if (e.tagName === 'CANVAS' && e.width > 1 && e.height > 1) {
        try { drawn.set(e, e.toDataURL(e.width * e.height > 1500000 ? 'image/webp' : 'image/png', 0.9)); } catch (err) {}
      }
      if (e.shadowRoot) read(e.shadowRoot);
    }
  })(document);
  const roots = [];                          // every open web-component interior
  (function gather(node) {
    for (const e of node.querySelectorAll('*'))
      if (e.shadowRoot) { roots.push(e.shadowRoot); gather(e.shadowRoot); }
  })(document);
  const places = [document, ...roots];

  // Fonts inside styles written in the page itself.
  const embed = (css, from) => css.replace(/url\\(\\s*["']?([^"')]+)["']?\\s*\\)/g, (whole, u) => {
    if (u.startsWith('data:')) return whole;
    let full; try { full = new URL(u, from).href; } catch (e) { return whole; }
    return given.fonts[full] ? 'url("' + given.fonts[full] + '")' : whole;
  });

  for (const place of places) {
    // Styles that scripts added rule by rule are not in the markup: write them out.
    for (const s of all(place, 'style')) {
      try {
        if (s.sheet && s.sheet.cssRules.length && !s.textContent.trim())
          s.textContent = [...s.sheet.cssRules].map(r => r.cssText).join('\\n');
      } catch (e) {}
      if (s.textContent.includes('url(')) s.textContent = embed(s.textContent, document.baseURI);
    }
    try {
      const adopted = (place.adoptedStyleSheets || [])
        .map(sh => [...sh.cssRules].map(r => r.cssText).join('\\n')).join('\\n');
      if (adopted) {
        const s = document.createElement('style');
        s.textContent = embed(adopted, document.baseURI);
        (place === document ? document.head : place).appendChild(s);
      }
    } catch (e) {}

    // Linked style sheets become styles written into the page.
    for (const link of all(place, 'link[rel~="stylesheet"]')) {
      const css = given.sheets[link.href];
      if (css === undefined || link.disabled) continue;
      const s = document.createElement('style');
      s.setAttribute('data-from', link.href);
      if (link.media && link.media !== 'all') s.media = link.media;
      s.textContent = css;
      link.replaceWith(s);
    }

    // Pictures: keep the address that was actually shown, and fill in ones still waiting.
    for (const img of all(place, 'img')) {
      const lazy = img.getAttribute('data-src') || img.getAttribute('data-lazy-src') ||
                   img.getAttribute('data-original') || img.getAttribute('data-lazy');
      const blank = !img.getAttribute('src') || img.getAttribute('src').startsWith('data:image/gif') ||
                    img.getAttribute('src').startsWith('data:image/svg');
      if (img.currentSrc && !img.currentSrc.startsWith('data:image/gif')) img.setAttribute('src', img.currentSrc);
      else if (lazy && blank) img.setAttribute('src', lazy);
      const set = img.getAttribute('data-srcset') || img.getAttribute('data-lazy-srcset');
      if (set && !img.getAttribute('srcset')) img.setAttribute('srcset', set);
      img.removeAttribute('loading');
      img.removeAttribute('crossorigin');
    }
    for (const src of all(place, 'source[data-srcset]'))
      if (!src.getAttribute('srcset')) src.setAttribute('srcset', src.getAttribute('data-srcset'));
    for (const e of all(place, '[data-bg], [data-background-image], [data-bg-src]')) {
      const u = e.getAttribute('data-bg') || e.getAttribute('data-background-image') || e.getAttribute('data-bg-src');
      if (u && getComputedStyle(e).backgroundImage === 'none') e.style.backgroundImage = 'url("' + u + '")';
    }

    // Drawings made by script are kept as pictures.
    for (const canvas of all(place, 'canvas')) {
      try {
        const shot = given.shots[canvas.getAttribute('data-vision-shot')] || drawn.get(canvas);
        if (!shot) continue;
        const img = document.createElement('img');
        img.src = shot;
        if (canvas.id) img.id = canvas.id;
        img.width = canvas.width; img.height = canvas.height;
        img.className = canvas.className; img.style.cssText = canvas.style.cssText;
        const box = canvas.getBoundingClientRect();
        if (!img.style.width) img.style.width = box.width + 'px';
        if (!img.style.height) img.style.height = box.height + 'px';
        canvas.replaceWith(img);
      } catch (e) {}                          // drawn from another site's pictures: left empty
    }

    // What has been typed or chosen in a form is part of how it looks.
    for (const f of all(place, 'input, textarea, select')) {
      try {
        if (f.tagName === 'TEXTAREA') f.textContent = f.value;
        else if (f.tagName === 'SELECT') [...f.options].forEach(o => o.toggleAttribute('selected', o.selected));
        else if (f.type === 'checkbox' || f.type === 'radio') f.toggleAttribute('checked', f.checked);
        else if (f.type !== 'password' && f.type !== 'file' && f.type !== 'hidden') f.setAttribute('value', f.value);
      } catch (e) {}
    }

    // Embedded frames (maps, players) cannot run in the copy: keep a box of the same size.
    for (const frame of all(place, 'iframe')) {
      const box = frame.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) { frame.remove(); continue; }
      const stand = document.createElement('div');
      stand.className = frame.className;
      stand.style.cssText = frame.style.cssText + ';width:' + box.width + 'px;height:' + box.height +
        'px;max-width:100%;background:rgba(127,127,127,.14);display:' +
        (getComputedStyle(frame).display === 'inline' ? 'inline-block' : getComputedStyle(frame).display);
      frame.replaceWith(stand);
    }

    all(place, 'script, noscript, base, meta[http-equiv], link[rel=preload], link[rel=modulepreload], ' +
               'link[rel=prefetch], link[rel=preconnect], link[rel=dns-prefetch], link[rel=manifest]')
      .forEach(e => e.remove());
    for (const e of all(place, '*'))
      for (const a of [...e.attributes])
        if (a.name.startsWith('on')) e.removeAttribute(a.name);
    for (const a of all(place, 'a[href^="javascript:" i]')) a.setAttribute('href', '#');
  }

  // Cookie notices and similar pop-overs: anything pinned to the window that says what it is.
  const notice = /cookie|consent|gdpr|onetrust|cookiebot|cmp-|privacy-banner|newsletter-popup|usercentrics|didomi|truste/i;
  for (const e of all(document, 'body *')) {
    const label = (e.id || '') + ' ' + (typeof e.className === 'string' ? e.className : '');
    if (!notice.test(label)) continue;
    const pos = getComputedStyle(e).position;
    if (pos === 'fixed' || pos === 'sticky' || pos === 'absolute') e.remove();
  }
  // ...or a small pinned box that talks about cookies and offers a button.
  for (const e of all(document, 'body *')) {
    if (!e.isConnected || getComputedStyle(e).position !== 'fixed') continue;
    const words = e.textContent || '';
    if (words.length < 900 && /cookies?/i.test(words) && e.querySelector('button, [role=button], a'))
      e.remove();
  }
  // A pop-over usually locks the page from scrolling; undo that.
  for (const e of [document.documentElement, document.body]) {
    if (getComputedStyle(e).overflowY === 'hidden') e.style.setProperty('overflow', 'auto', 'important');
    if (getComputedStyle(e).position === 'fixed') e.style.setProperty('position', 'static', 'important');
  }

  const head = document.head;
  // Things that scripts were going to reveal on scroll stay visible.
  const settle = document.createElement('style');
  settle.textContent = 'html{scroll-behavior:auto!important}' +
    '[data-aos]{opacity:1!important;transform:none!important}' +
    '.wow,.lazyload,.lazyloading,.lazy{visibility:visible!important;opacity:1!important}';
  head.appendChild(settle);
  // No referrer: sites that refuse to hand their pictures to other pages allow this.
  const quiet = document.createElement('meta');
  quiet.name = 'referrer'; quiet.content = 'no-referrer';
  head.prepend(quiet);
  const base = document.createElement('base');
  base.href = location.href;
  base.target = '_blank';
  head.prepend(base);
  const charset = document.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  all(document, 'meta[charset]').forEach(e => e.remove());
  head.prepend(charset);

  const root = document.documentElement;
  // getHTML writes web-component interiors out in a form the browser rebuilds on load.
  const html = (roots.length && root.getHTML)
    ? root.getHTML({ shadowRoots: roots, serializableShadowRoots: true })
    : null;
  if (html !== null) {
    const attrs = [...root.attributes].map(a => ' ' + a.name + '="' + a.value.replace(/"/g, '&quot;') + '"').join('');
    return '<!DOCTYPE html>\\n<html' + attrs + '>' + html + '</html>';
  }
  return '<!DOCTYPE html>\\n' + root.outerHTML;
}
"""


def find_address(text: str) -> str | None:
    """The first web address in a request, as a full URL; None when there is none."""
    found = ADDRESS.search(SPOKEN_DOT.sub(".", text))
    if not found:
        return None
    url = found.group(0).rstrip(".,;:!?)")
    return url if url.lower().startswith("http") else "https://" + url


def _start():
    global _pw, _browser
    from playwright.sync_api import sync_playwright
    if _pw is None:
        _pw = sync_playwright().start()
    problem = None
    for channel in ("chrome", "msedge", None):
        try:
            _browser = _pw.chromium.launch(channel=channel, headless=True)
            return
        except Exception as e:
            problem = e
    raise RuntimeError(f"No browser could be started: {problem}")


def _as_data(url: str, kind: str, body: bytes) -> str:
    ext = urlparse(url).path.rsplit(".", 1)[-1].lower()
    mime = FONT_TYPES.get(ext) or (kind.split(";")[0].strip() if kind.startswith(("font/", "application/font", "application/vnd")) else "font/woff2")
    return f"data:{mime};base64,{base64.b64encode(body).decode('ascii')}"


def _sheet(url: str, got: dict, fetch, fonts: dict, depth: int = 0) -> str:
    """The text of the style sheet at `url`, made to work from anywhere: sheets it imports
    are written in, addresses are made absolute, and fonts are embedded. `got` holds what
    the page loaded; `fetch` gets anything it did not."""
    body = got.get(url)
    if body is None:
        body = fetch(url)
    if not body or len(body) > SHEET_BYTES:
        return ""
    css = body.decode("utf-8", "replace").lstrip("\ufeff")
    css = re.sub(r"@charset\s+[^;]+;", "", css, flags=re.I)

    def imported(found):
        if depth >= 3:
            return ""
        inner = _sheet(urljoin(url, found.group(1)), got, fetch, fonts, depth + 1)
        media = found.group(2).strip()
        return f"@media {media} {{\n{inner}\n}}" if media and not media.startswith(("layer", "supports")) else inner

    def absolute(found):
        ref = found.group(1) or found.group(2) or found.group(3) or ""
        if not ref or ref.startswith(("data:", "#", "about:", "blob:")):
            return found.group(0)
        full = urljoin(url, ref)
        return f'url("{fonts.get(full.split("#")[0], full)}")'

    css = CSS_IMPORT.sub(imported, css)
    css = CSS_URL.sub(absolute, css)
    return css.replace("</style", "<\\/style")


def _snapshot(url: str, report=None) -> str:
    host = urlparse(url).netloc
    report = report or (lambda stage, percent=None: None)
    report(f"Opening {host}", 5)
    if _browser is None or not _browser.is_connected():
        _start()
    context = _browser.new_context(viewport={"width": 1366, "height": 900})
    try:
        page = context.new_page()
        seen = []                                  # style sheets and fonts the page loaded

        def route(r):
            request = r.request
            if request.resource_type == "media" or SKIP.search(request.url):
                return r.abort()
            return r.continue_()

        page.route("**/*", route)
        page.on("response", lambda r: seen.append(r) if r.request.resource_type in ("stylesheet", "font") else None)
        try:
            response = page.goto(url, wait_until="domcontentloaded", timeout=OPEN_TIMEOUT)
        except Exception as e:
            reason = str(e).splitlines()[0]
            if "ERR_NAME_NOT_RESOLVED" in reason:
                raise ValueError(f"There is no site at {urlparse(url).netloc}. Check the address.")
            raise ValueError(f"{urlparse(url).netloc} would not open for me; some sites block "
                             "automatic copies. Upload a screenshot of it instead and I will "
                             "build from that.")
        if response is not None and response.status >= 400:
            raise ValueError(f"{urlparse(url).netloc} refused the request (error {response.status}). "
                             "Upload a screenshot of it instead and I will build from that.")
        report(f"Loading {host}", 25)
        for wait in (lambda: page.wait_for_load_state("load", timeout=LOAD_TIMEOUT),
                     lambda: report("Scrolling through the page for late pictures", 45),
                     lambda: page.evaluate(SCROLL),
                     lambda: page.wait_for_load_state("networkidle", timeout=QUIET_TIMEOUT)):
            try:
                wait()
            except Exception:
                pass                               # a slow picture must not lose the page

        report("Collecting styles and fonts", 70)
        # What the page loaded, by address. Fonts first, so sheets can embed them.
        got, fonts, total = {}, {}, 0
        for r in seen:
            try:
                if not r.ok:
                    continue
                body = r.body()
            except Exception:
                continue
            if r.request.resource_type == "font":
                if len(body) <= FONT_BYTES and total + len(body) <= FONTS_TOTAL:
                    total += len(body)
                    fonts[r.url.split("#")[0]] = _as_data(r.url, r.headers.get("content-type", ""), body)
            else:
                got[r.url] = body

        def fetch(address):
            try:
                reply = context.request.get(address, timeout=5_000)
                return reply.body() if reply.ok else b""
            except Exception:
                return b""

        try:
            links = page.evaluate(SHEETS)
        except Exception:
            links = []
        sheets = {}
        for link in dict.fromkeys(links):
            css = _sheet(link, got, fetch, fonts)
            if css:
                sheets[link] = css                 # one that could not be read stays a link
        report("Putting the copy together", 90)
        shots = {}
        try:
            count = min(page.evaluate(UNREADABLE), SHOTS)
            if count:
                hide = page.add_style_tag(content=HIDE_REST)
                for n in range(count):
                    try:
                        picture = page.locator(f'canvas[data-vision-shot="{n}"]').screenshot(
                            omit_background=True, timeout=3_000)
                        shots[str(n)] = "data:image/png;base64," + base64.b64encode(picture).decode("ascii")
                    except Exception:
                        pass                       # hidden or off the page: left out
                hide.evaluate("e => e.remove()")
                page.evaluate("window.scrollTo(0, 0)")
        except Exception:
            pass
        return page.evaluate(SNAPSHOT, {"sheets": sheets, "fonts": fonts, "shots": shots})
    finally:
        context.close()


def snapshot(url: str, report=None) -> dict:
    """Copy the page at `url`. Returns {"html", "url", "seconds"}. `report(stage, percent)`
    is called as the copy moves on."""
    began = time.time()
    kept = _recent.get(url)
    if kept and began - kept[0] < KEEP_SECONDS:
        return {**kept[1], "seconds": 0.1}
    html = _worker.submit(_snapshot, url, report).result()
    result = {"html": html, "url": url, "seconds": round(time.time() - began, 1)}
    for old in [k for k, v in _recent.items() if began - v[0] >= KEEP_SECONDS]:
        del _recent[old]
    _recent[url] = (began, result)
    return result
