"""What an agent is doing right now, for the frontend to show while it waits.

A request that takes a while is given a Live object. The agent writes to it as it goes
(the stage it is at, the page as far as it has been written, how far a render has got),
and the frontend reads it a few times a second through /api/live/{id}.
"""
import threading


class Live:
    def __init__(self):
        self._lock = threading.Lock()
        self.stage = ""            # what is happening, in a few plain words
        self.percent = None        # 0..100 when the length of the job is known
        self.mode = None           # "write": a whole page is being written; "edit": changes to one
        self.code = ""             # the model's reply so far
        self.run = 0               # goes up when the reply starts again from nothing
        self.html = None           # "edit" mode: the page with the changes made so far
        self.html_seq = 0          # goes up each time `html` changes
        self.steps = []            # things finished so far
        self.done = False

    def at(self, stage: str, percent: float | None = None) -> None:
        with self._lock:
            self.stage = stage
            self.percent = None if percent is None else max(0, min(100, round(percent)))

    def write(self, code: str, mode: str) -> None:
        """The reply so far. Each call gives all of it, not only what is new."""
        with self._lock:
            if not code.startswith(self.code[:200]):
                self.run += 1
            self.code, self.mode = code, mode

    def page(self, html: str) -> None:
        with self._lock:
            self.html = html
            self.html_seq += 1

    def step(self, text: str) -> None:
        with self._lock:
            self.steps.append(text)

    def read(self, run: int = -1, at: int = 0, page: int = 0) -> dict:
        """What is new for a reader who has `at` characters of reply number `run` and has
        seen page number `page`. Only the new part is sent, so reading often stays cheap."""
        with self._lock:
            fresh = run != self.run or at > len(self.code)
            return {
                "stage": self.stage, "percent": self.percent, "mode": self.mode,
                "run": self.run, "restart": fresh,
                "code": self.code if fresh else self.code[at:],
                "html": self.html if self.html_seq != page else None,
                "html_seq": self.html_seq, "steps": list(self.steps), "done": self.done,
            }
