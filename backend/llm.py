import os
from anthropic import Anthropic
from dotenv import load_dotenv

load_dotenv()

MODEL = os.getenv("CLAUDE_MODEL", "claude-haiku-5-5")
_client = None


def _get_client():
    global _client
    if _client is None:
        if not os.getenv("ANTHROPIC_API_KEY"):
            raise RuntimeError("ANTHROPIC_API_KEY is missing from .env")
        _client = Anthropic()          # reads ANTHROPIC_API_KEY
    return _client


def ask_llm(system, user, json_mode=False, fast=False):
    """fast=True is for short spoken replies: the model spends less effort before answering."""
    if json_mode:
        system += "\n\nReply with one JSON object only: no code fences, no text before or after it."
    extra = {"max_tokens": 2000, "output_config": {"effort": "low"}} if fast else {"max_tokens": 16000}
    message = _get_client().messages.create(
        model=MODEL,
        system=system,
        messages=[{"role": "user", "content": user}],
        **extra,
    )
    text = "".join(block.text for block in message.content if block.type == "text").strip()
    if json_mode:
        text = text[text.find("{"): text.rfind("}") + 1]
    return text