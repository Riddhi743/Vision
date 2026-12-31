"""Speech for VISION: speech-to-text, translation and text-to-speech, all local.

    hear      faster-whisper (Whisper large-v3): any spoken language -> its text + English
    translate TranslateGemma through Ollama: text between languages
    speak     Indic Parler-TTS: text -> a natural voice in English and Indian languages

Each model loads the first time it is used, so the API starts instantly and a
missing model only breaks its own feature. Test each part on its own with:

    python speech.py
"""
import glob
import io
import os
import re
import sys
import threading
import wave
from core.llm import ask_llm
import numpy as np

# "medium" (1.5 GB) fits a 4 GB graphics card and handles Hindi well. "large-v3" (3 GB) is
# more accurate but needs about 5 GB of graphics memory; "small" is faster and weaker.
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "medium")
WHISPER_LANGUAGE = os.getenv("WHISPER_LANGUAGE") or None      # e.g. "hi" to stop wrong guesses
TTS_MODEL = os.getenv("TTS_MODEL", "ai4bharat/indic-parler-tts")
# Which voice speaks replies. "browser" (the default) leaves it to the browser's built-in
# voices, which answer at once. "parler" uses the Indic Parler-TTS model here: a nicer
# voice, but it needs about 6 GB of free graphics memory on top of Whisper. On a 4 GB card
# it fills the memory and the whole backend stops responding.
TTS_ENGINE = os.getenv("TTS_ENGINE", "browser").lower()

# Language codes as Whisper reports them.
NAMES = {
    "en": "English", "hi": "Hindi", "bn": "Bengali", "ta": "Tamil", "te": "Telugu",
    "mr": "Marathi", "gu": "Gujarati", "kn": "Kannada", "ml": "Malayalam",
    "pa": "Punjabi", "ur": "Urdu", "as": "Assamese", "or": "Odia", "ne": "Nepali",
}
# Voices the Indic Parler-TTS model card recommends for each language.
SPEAKERS = {
    "en": "Mary", "hi": "Divya", "bn": "Aditi", "ta": "Jaya", "te": "Lalitha",
    "mr": "Sunita", "gu": "Neha", "kn": "Anu", "ml": "Anjali",
}
# Supported by the voice model, but with no named speaker.
UNNAMED_VOICE = {"ur", "as", "or", "ne"}

_load = threading.Lock()      # one model loads at a time
_gpu = threading.Lock()       # one speech job on the GPU at a time
_stt = None
_stt_loader = None            # background thread that loads (or downloads) Whisper
_stt_error = None             # why the last load failed, if it did
_tts = None


def _windows_gpu_path():
    """Help faster-whisper find the NVIDIA libraries that PyTorch already ships on Windows."""
    if os.name != "nt":
        return
    folders = []
    for base in sys.path:
        folders += glob.glob(os.path.join(base, "torch", "lib"))
        folders += glob.glob(os.path.join(base, "nvidia", "*", "bin"))
    for folder in folders:
        os.environ["PATH"] = folder + os.pathsep + os.environ.get("PATH", "")
        try:
            os.add_dll_directory(folder)
        except OSError:
            pass


# ---------------------------------------------------------------------------
# Speech to text
# ---------------------------------------------------------------------------

def _whisper():
    global _stt
    with _load:
        if _stt is None:
            _windows_gpu_path()
            from faster_whisper import WhisperModel
            try:
                model = WhisperModel(WHISPER_MODEL, device="cuda", compute_type="float16")
                # Loading can succeed with a broken GPU setup; a real run shows it.
                segments, _ = model.transcribe(np.zeros(16000, dtype=np.float32), language="en")
                list(segments)
                _stt = model
            except Exception as e:
                print(f"[speech] Whisper cannot use the GPU ({e}). Using a small model on CPU.",
                      file=sys.stderr)
                _stt = WhisperModel(os.getenv("WHISPER_CPU_MODEL", "small"),
                                    device="cpu", compute_type="int8")
    return _stt


def warm():
    """Start loading Whisper in the background, if it is not loaded or loading already."""
    global _stt_loader

    def load():
        global _stt_error
        try:
            model = _whisper()
            # The first run of each path is slow: the voice detector and the language check
            # load on first use. Do that now, not on the user's first words.
            noise = np.random.default_rng(0).normal(0, 0.05, 32000).astype(np.float32)
            with _gpu:
                list(model.transcribe(noise, language=None, beam_size=1, vad_filter=True)[0])
                list(model.transcribe(noise, language=None, beam_size=1)[0])
            _stt_error = None
        except Exception as e:
            _stt_error = e
            print(f"[speech] Whisper could not be loaded: {e}", file=sys.stderr)

    if _stt is None and (_stt_loader is None or not _stt_loader.is_alive()):
        _stt_loader = threading.Thread(target=load, daemon=True)
        _stt_loader.start()


def hear(audio: bytes, wait: bool = False, language: str | None = None) -> dict:
    """Recorded audio (webm, wav, mp3...) -> what was said, in its own language and in English.

    While the model is still loading or downloading this fails at once instead of
    waiting, so the browser's own recognition can answer in the meantime.
    Pass wait=True to block until the model is ready.
    """
    if _stt is None and not wait:
        warm()
        raise RuntimeError(f"the speech model is not ready yet ({_stt_error or 'still loading'})")
    model = _whisper()
    with _gpu:
        # Naming the language skips working it out, which is a third of the time for a short request.
        segments, info = model.transcribe(io.BytesIO(audio), language=language or WHISPER_LANGUAGE,
                                          beam_size=5, vad_filter=True)
        text = " ".join(s.text.strip() for s in segments).strip()
        language = info.language
        english = text
        if text and language != "en":
            segments, _ = model.transcribe(io.BytesIO(audio), language=language,
                                           task="translate", beam_size=5, vad_filter=True)
            english = " ".join(s.text.strip() for s in segments).strip() or text
    return {"text": text, "english": english, "language": language}


def captions(path: str, language: str | None = None, translate: bool = False) -> tuple[list, str]:
    """Timed lines for a video's speech: ([(start, end, text), ...], language).
    `path` is an audio file. translate=True writes the lines in English.
    Lines are kept short (a few words, a few seconds) so each fits on screen while it is said."""
    model = _whisper()
    lines = []
    with _gpu:
        segments, info = model.transcribe(path, language=language or None,
                                          task="translate" if translate else "transcribe",
                                          beam_size=5, vad_filter=True, word_timestamps=True)
        for segment in segments:
            words = [w for w in (segment.words or []) if w.word.strip()]
            if not words:
                if segment.text.strip():
                    lines.append((segment.start, segment.end, segment.text.strip()))
                continue
            line = []
            for word in words:
                text = "".join(w.word for w in line + [word]).strip()
                # Start a new line when this one is long enough, or after a pause.
                if line and (len(text) > 34 or word.end - line[0].start > 3.5 or word.start - line[-1].end > 0.7):
                    lines.append((line[0].start, line[-1].end, "".join(w.word for w in line).strip()))
                    line = []
                line.append(word)
            if line:
                lines.append((line[0].start, line[-1].end, "".join(w.word for w in line).strip()))
    return lines, info.language


# ---------------------------------------------------------------------------
# Wake phrase
# ---------------------------------------------------------------------------

# "Hey Vision" at the start of what was said. Whisper sometimes writes "version".
WAKE = re.compile(r"^\W*(?:hey|hay|hai|hei|hi|hii|hello|ok|okay)\W+"
                  r"(?:vision|visions|version|vizion|vishan|vishon|vishen|vijan|wision|visan)\b[\s,.!?:;-]*", re.I)
# The same phrase as Whisper writes it in Devanagari, when the request itself is in Hindi.
WAKE_LOCAL = re.compile(r"^\W*(?:हे|है|हेय|हाय|हेलो|हैलो|ओके)\W+(?:विजन|विज़न|विशन|वीजन|वर्जन)\W*")


def _words(audio: bytes, language, task: str = "transcribe"):
    """One quick pass of the speech model. Returns (text, language)."""
    segments, info = _stt.transcribe(io.BytesIO(audio), language=language, task=task, beam_size=1,
                                     vad_filter=True, condition_on_previous_text=False)
    return " ".join(s.text.strip() for s in segments).strip(), info.language


def wake(audio: bytes, language: str | None = None) -> dict:
    """Does this stretch of speech start with "Hey Vision"?

    Returns {"wake": False}, or {"wake": True, "heard": ...} where heard is the request
    spoken after the phrase in the same breath (as hear() gives it), or None when only
    the phrase was said. Runs on this computer only.

    Built to answer fast: English speech, the usual case, takes a single pass.
    """
    if _stt is None:
        warm()
        raise RuntimeError(f"the speech model is not ready yet ({_stt_error or 'still loading'})")
    with _gpu:
        said, language = _words(audio, language or WHISPER_LANGUAGE)
        found = WAKE.match(said) or WAKE_LOCAL.match(said)
        if not found and language != "en":
            # A short English phrase can be taken for another language. Check it as English.
            english = _words(audio, "en")[0]
            match = WAKE.match(english)
            if not match:
                return {"wake": False, "said": said}
            if len(re.findall(r"\w+", english[match.end():])) < 2:
                return {"wake": True, "heard": None}
            found = WAKE_LOCAL.match(said)
        if not found and language == "en":
            return {"wake": False, "said": said}
        rest = said[found.end():].strip() if found else said
        if len(re.findall(r"\w+", rest)) < 2:
            return {"wake": True, "heard": None}
        english = rest
        if language != "en":
            english = WAKE.sub("", _words(audio, language, task="translate")[0], count=1).strip() or rest
    return {"wake": True, "heard": {"text": rest, "english": english, "language": language}}


# ---------------------------------------------------------------------------
# Translation
# ---------------------------------------------------------------------------

def translate(text: str, target: str, source: str = "en") -> str:
    """Translate text between two language codes, e.g. translate("Hello", "hi")."""
    if not text.strip() or target == source:
        return text
    src, tgt = NAMES.get(source, source), NAMES.get(target, target)
    # TranslateGemma expects exactly one user message in this shape.
    from core.llm import ask_llm
    return ask_llm(
        f"You are a professional {src} to {tgt} translator. "
        f"Reply with only the {tgt} translation: no notes, no quotation marks.",
        text,
        fast=True,
    ).strip()


# ---------------------------------------------------------------------------
# Text to speech
# ---------------------------------------------------------------------------

def _parler():
    global _tts
    with _load:
        if _tts is None:
            import torch
            from parler_tts import ParlerTTSForConditionalGeneration
            from transformers import AutoTokenizer
            device = "cuda:0" if torch.cuda.is_available() else "cpu"
            model = ParlerTTSForConditionalGeneration.from_pretrained(TTS_MODEL).to(device)
            words = AutoTokenizer.from_pretrained(TTS_MODEL)
            voice = AutoTokenizer.from_pretrained(model.config.text_encoder._name_or_path)
            _tts = (model, words, voice, device)
    return _tts


def speak(text: str, language: str = "en") -> bytes:
    """Text -> spoken audio as WAV bytes. Raises ValueError for a language with no voice."""
    if TTS_ENGINE != "parler":
        raise RuntimeError("the backend voice is off; the browser's voice is used (TTS_ENGINE=parler turns it on)")
    text = text.strip()[:500]
    if not text:
        raise ValueError("Nothing to say.")
    speaker = SPEAKERS.get(language)
    if speaker is None and language not in UNNAMED_VOICE:
        raise ValueError(f"There is no voice for language '{language}'.")
    who = f"{speaker}'s voice is warm and clear," if speaker else "A female speaker with a warm, clear voice,"
    description = f"{who} speaking at a moderate pace. Very clear audio with no background noise."

    import torch
    model, words, voice, device = _parler()
    with _gpu, torch.inference_mode():
        d = voice(description, return_tensors="pt").to(device)
        p = words(text, return_tensors="pt").to(device)
        out = model.generate(input_ids=d.input_ids, attention_mask=d.attention_mask,
                             prompt_input_ids=p.input_ids, prompt_attention_mask=p.attention_mask)
    return to_wav(out.cpu().numpy().squeeze(), model.config.sampling_rate)


def to_wav(samples, rate: int) -> bytes:
    samples = np.asarray(samples, dtype=np.float32)
    # The model's loudness varies a lot from one sentence to the next (some come out at a
    # tenth of full volume), so bring every clip up to the same level.
    peak = float(np.abs(samples).max()) if samples.size else 0.0
    if peak > 1e-4:
        samples = samples * (0.9 / peak)
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(rate))
        w.writeframes(pcm.tobytes())
    return buffer.getvalue()


# ---------------------------------------------------------------------------
# Self-test:  python speech.py
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    sentence = "Hello, I am Vision. Upload a file and ask me anything about it."

    print("1. Translate English to Hindi ...")
    hindi = None
    try:
        hindi = translate(sentence, "hi")
        print("   PASS:", hindi)
    except Exception as e:
        print("   FAIL:", e)

    print("2. Speak (writes test_english.wav and test_hindi.wav) ...")
    spoken = None
    try:
        spoken = speak(sentence, "en")
        open("test_english.wav", "wb").write(spoken)
        if hindi:
            open("test_hindi.wav", "wb").write(speak(hindi, "hi"))
        print("   PASS: play the files to check the voices")
    except Exception as e:
        print("   FAIL:", e)

    print("3. Hear (transcribes the audio from step 2) ...")
    try:
        if spoken is None:
            raise RuntimeError("step 2 produced no audio; record a test.wav and call hear() on it")
        print("   PASS:", hear(spoken, wait=True))
    except Exception as e:
        print("   FAIL:", e)