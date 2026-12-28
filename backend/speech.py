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
import sys
import threading
import wave
from llm import ask_llm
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
            _whisper()
            _stt_error = None
        except Exception as e:
            _stt_error = e
            print(f"[speech] Whisper could not be loaded: {e}", file=sys.stderr)

    if _stt is None and (_stt_loader is None or not _stt_loader.is_alive()):
        _stt_loader = threading.Thread(target=load, daemon=True)
        _stt_loader.start()


def hear(audio: bytes, wait: bool = False) -> dict:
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
        segments, info = model.transcribe(io.BytesIO(audio), language=WHISPER_LANGUAGE,
                                          beam_size=5, vad_filter=True)
        text = " ".join(s.text.strip() for s in segments).strip()
        language = info.language
        english = text
        if text and language != "en":
            segments, _ = model.transcribe(io.BytesIO(audio), language=language,
                                           task="translate", beam_size=5, vad_filter=True)
            english = " ".join(s.text.strip() for s in segments).strip() or text
    return {"text": text, "english": english, "language": language}


# ---------------------------------------------------------------------------
# Translation
# ---------------------------------------------------------------------------

def translate(text: str, target: str, source: str = "en") -> str:
    """Translate text between two language codes, e.g. translate("Hello", "hi")."""
    if not text.strip() or target == source:
        return text
    src, tgt = NAMES.get(source, source), NAMES.get(target, target)
    # TranslateGemma expects exactly one user message in this shape.
    from llm import ask_llm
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