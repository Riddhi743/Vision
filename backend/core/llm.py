import os
import time

import httpx2
from anthropic import Anthropic, DefaultHttpxClient
from dotenv import load_dotenv

load_dotenv()

MODEL = os.getenv("CLAUDE_MODEL", "claude-haiku-5-5")
_client = None


def _get_client():
    global _client
    if _client is None:
        if not os.getenv("ANTHROPIC_API_KEY"):
            raise RuntimeError("ANTHROPIC_API_KEY is missing from .env")
        # Connections are kept open for two minutes instead of five seconds, so a request
        # soon after another does not pay for connecting again.
        _client = Anthropic(http_client=DefaultHttpxClient(        # reads ANTHROPIC_API_KEY
            limits=httpx2.Limits(max_connections=100, max_keepalive_connections=20, keepalive_expiry=120)))
    return _client


def connect():
    """Build the client and open its connection at start-up, so the first request of the
    day does not pay for it. Costs nothing; a failure is left for the real request to report."""
    try:
        _get_client().models.retrieve(MODEL)
    except Exception:
        pass


def ask_llm(system, user, json_mode=False, fast=False, effort=None, on_text=None):
    """fast=True is for short spoken replies: the model spends less effort before answering.
    effort ("low", "medium", ...) sets that on its own and keeps room for a long reply.
    on_text, when given, is called with the reply so far a few times a second while it
    is being written."""
    if json_mode:
        system += "\n\nReply with one JSON object only: no code fences, no text before or after it."
    extra = {"max_tokens": 2000 if fast else 16000}
    if fast or effort:
        extra["output_config"] = {"effort": effort or "low"}
    request = dict(model=MODEL, system=system, messages=[{"role": "user", "content": user}], **extra)
    if on_text is None:
        message = _get_client().messages.create(**request)
    else:
        so_far, told = [], 0.0
        with _get_client().messages.stream(**request) as stream:
            for piece in stream.text_stream:
                so_far.append(piece)
                if time.monotonic() - told >= 0.12:
                    told = time.monotonic()
                    on_text("".join(so_far))
            message = stream.get_final_message()
        on_text("".join(so_far))
    text = "".join(block.text for block in message.content if block.type == "text").strip()
    if json_mode:
        text = text[text.find("{"): text.rfind("}") + 1]
    return text