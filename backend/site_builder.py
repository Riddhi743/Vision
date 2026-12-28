"""Website builder agent.

One call to the model per request. The model either asks one short question
(when it does not know enough to build) or returns a complete HTML document.

A session remembers the conversation, the reference image and the current page,
so "build a website like this" -> question -> uploaded image -> page works across
several requests, and later requests revise the page instead of starting again.
"""
from llm import ask_llm

MAX_TURNS = 10                 # conversation lines kept per session
IMAGE_TYPES = ("image/jpeg", "image/png", "image/gif", "image/webp")

SYSTEM = """You are the website builder agent of VISION, a voice console. Requests are often
spoken, so they can be short or loosely worded.

Reply in exactly one of two forms:

A. A question. Start the reply with "ASK:" followed by one or two short plain-text
   sentences. No lists, no markdown. It is read aloud.
B. The website. One complete HTML document that starts with <!DOCTYPE html> and ends
   with </html>. Nothing before or after it, no code fences, no commentary.

When to ask (form A):
- The request points at something you cannot see, such as "like this", "this image",
  "this design", "the screenshot" or "same as that site", and no reference image is
  attached. Ask them to upload the image with the "Add a reference image" button, or to
  describe the look they want.
- The request gives a link. You cannot open links. Ask for a screenshot of the page or
  a description of it.
- The request does not say what the site is for, for example only "build a website".
  Ask what it is for (the business, product, person or event), and mention that they
  can also upload a reference image.

When to build (form B):
- The request names a subject or purpose. Build even if details are missing: choose the
  sections, copy, colours and type yourself. Never ask about colours, fonts, sections or
  other details you can decide.
- A reference image is attached. If no subject was given, keep the kind of site the
  image shows.
- The user tells you to decide, or you have already asked twice in this conversation.
  Build with your best assumptions.
- A current page exists and the request is a change to it. Return the full updated
  document and change only what was asked.

Building rules:
- One self-contained file: CSS in a <style> tag, JavaScript in a <script> tag. No
  external files, frameworks or image URLs. For imagery use CSS gradients, inline SVG
  and shapes.
- Responsive from phone to desktop, with real, specific copy (no lorem ipsum), a clear
  visual hierarchy, hover and focus states, and readable contrast.
- With a reference image: follow its layout, spacing, colour palette and typographic
  feel closely. Write new copy for the user's subject. Do not reproduce logos, brand
  names or photographs from the image.
- Links go to sections on the same page."""


def new_session() -> dict:
    return {"html": None, "turns": [], "image": None}


def set_image(session: dict, media_type: str, data: str) -> None:
    """Attach a reference image (base64) to the session."""
    if media_type not in IMAGE_TYPES:
        raise ValueError("The reference image must be a JPEG, PNG, GIF or WebP file.")
    session["image"] = {"media_type": media_type, "data": data}


def _clean(text: str) -> str:
    """Drop a code fence if the model wrapped its reply in one."""
    text = text.strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[-1]
        if text.rstrip().endswith("```"):
            text = text.rstrip()[:-3]
    return text.strip()


def build(instruction: str, session: dict) -> dict:
    """Ask a question or build the page. Returns {"html": ..., "question": ...}; one is None."""
    instruction = instruction.strip()
    if not instruction:
        raise ValueError("Say or type what you want built.")

    parts = [f"Reference image attached: {'yes' if session['image'] else 'no'}"]
    if session["turns"]:
        parts.append("Earlier in this conversation:\n" + "\n".join(session["turns"]))
    if session["html"]:
        parts.append("Current page:\n" + session["html"])
    parts.append("Request: " + instruction)

    content = []
    if session["image"]:
        content.append({"type": "image", "source": {"type": "base64", **session["image"]}})
    content.append({"type": "text", "text": "\n\n".join(parts)})

    reply = _clean(ask_llm(SYSTEM, content))
    session["turns"].append("User: " + instruction)

    lowered = reply.lower()
    start = lowered.find("<!doctype")
    if start < 0:
        start = lowered.find("<html")
    if reply.upper().startswith("ASK:") or start < 0:
        question = reply[4:].strip() if reply.upper().startswith("ASK:") else reply
        if not question:
            raise ValueError("The builder returned nothing. Try again.")
        session["turns"].append("You asked: " + question)
        del session["turns"][:-MAX_TURNS]
        return {"html": None, "question": question}

    html = reply[start:]
    if "</html>" not in html.lower():
        raise ValueError("The page was cut off before it finished. Ask for a simpler page, or fewer sections.")
    session["html"] = html
    session["turns"].append("You built the page.")
    del session["turns"][:-MAX_TURNS]
    return {"html": html, "question": None}
