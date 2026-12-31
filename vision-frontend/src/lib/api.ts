/* Calls to the VISION backend (api.py) and the shapes it returns. */

export type Cell = string | number | boolean | null;

export interface Table {
  columns: string[];
  rows: Cell[][];
  total: number;
}

export interface Dataset {
  dataset_id: string;
  source: string;
  rows: number;
  columns: string[];
  issues: string[];
  preview: Table;
}

export interface Answer {
  question: string;
  explanation: string;
  sql: string;
  assumptions: string;
  source: string;
  seconds: number;
  table: Table | null;
}

export interface Site {
  site_id: string;
  html: string;
}

/** What /api/site returns: the page, or a question when the builder needs to know more. */
export interface SiteReply {
  site_id: string;
  html: string | null;
  question: string | null;
  /** Something to say instead of the usual "ready" line, e.g. after copying a live page. */
  note?: string | null;
}

/** What the research agent found (from /api/research, or /api/chat when it handed over). */
export interface Research {
  spoken: string;
  /** "High", "Medium" or "Low", then a short reason. */
  confidence: string;
  /** "Quick" or "Deep", then a short reason. */
  depth: string;
  details: string;
  sources: { url: string; title: string; used: "cited" | "read" | "found" }[];
  searches: number;
  pages_read: number;
  seconds: number;
}
export interface ChatReply {
  chat_id: string;
  reply: string;
  research: Research | null;
  /** Set when the request is something to do, not to answer: send it to this agent. */
  handoff?: "browser" | "computer";
}

/** Whether calls can be made through the user's phone, and the saved contacts. */
export interface PhoneState {
  /** False until the backend has finished its first Bluetooth check. */
  checked: boolean;
  /** A phone is connected and Phone Link is installed: a call can start now. */
  ready: boolean;
  message: string;
  contacts: Record<string, string>;
}

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(await readError(res));
  return res.json() as Promise<T>;
}

/** What /api/browse and /api/computer return after each request to those agents. */
export interface BrowseReply {
  session_id: string;
  reply: string;
  /** For a confirmation: the exact command or file it is asking about. */
  detail?: string;
  /** Set when the agent needs the user's answer before it can go on. */
  waiting: "question" | "confirm" | null;
  page: { title: string; url: string } | null;
  /** The app window the computer agent opened, now shown in the preview panel. */
  window?: { id: number; title: string } | null;
  /** What it did during this request, in plain words. */
  steps: string[];
}

/** A reference image for the website builder, ready to send. */
export interface Reference {
  name: string;
  /** Base64 JPEG without the "data:" prefix. */
  data: string;
}

/** Read an image file, shrink it if it is very large, and encode it as a JPEG. */
export async function readReference(file: File): Promise<Reference> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file, such as a PNG or JPEG.");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That image could not be read. Try a PNG or JPEG.");
  }
  // Sized by width, so a long full-page screenshot keeps its text sharp.
  const scale = Math.min(1, 1600 / bitmap.width, 14000 / bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("That image could not be read.");
  ctx.fillStyle = "#ffffff"; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return { name: file.name, data: canvas.toDataURL("image/jpeg", 0.85).split(",")[1] ?? "" };
}

async function readError(res: Response): Promise<string> {
  try {
    const body = await res.json();
    return typeof body.detail === "string" ? body.detail : `Request failed (${res.status}).`;
  } catch {
    return res.status >= 500
      ? "The backend is not responding. Start uvicorn on port 8000."
      : `Request failed (${res.status}).`;
  }
}

export async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return res.json() as Promise<T>;
}

export async function uploadFile(file: File): Promise<Dataset> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/upload", { method: "POST", body: form });
  if (!res.ok) throw new Error(await readError(res));
  return res.json() as Promise<Dataset>;
}

/** Round-trip time to the backend in milliseconds, or null when it cannot be reached. */
export async function ping(): Promise<{ ms: number; model?: string } | null> {
  const started = performance.now();
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { model?: string };
    return { ms: Math.round(performance.now() - started), model: body.model };
  } catch {
    return null;
  }
}
/** The video being edited (from /api/video and /api/video/upload). */
export interface VideoState {
  session_id: string;
  video: {
    url: string;
    name: string;
    seconds: number;
    width: number;
    height: number;
    fps: number;
    audio: boolean;
    bytes: number;
  } | null;
  /** Names of extra uploaded clips waiting to be joined on. */
  extras: string[];
  /** Separate files made on request: a GIF, an MP3 or a WebM. */
  exports: { url: string; name: string; kind: string }[];
  /** What has been done to the video so far, oldest first. */
  edits: string[];
  can_undo: boolean;
}
/** What /api/video adds after a request. */
export interface VideoReply extends VideoState {
  reply: string;
  /** Set when the editor needs to know more before it can go on. */
  question: string | null;
  steps: string[];
}

/* Sends a video. `onProgress` is called with 0..1 as the file goes up; after 1 the
   backend is still preparing it. Uses XMLHttpRequest because fetch cannot report progress. */
export function uploadVideo(file: File, sessionId: string | null, onProgress?: (sent: number) => void, liveId?: string): Promise<VideoState> {
  const form = new FormData();
  form.append("file", file);
  if (sessionId) form.append("session_id", sessionId);
  if (liveId) form.append("live_id", liveId);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/video/upload");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new Error("The backend is not responding. Start uvicorn on port 8000."));
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON; handled below */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body) return resolve(body as VideoState);
      const detail = (body as { detail?: unknown } | null)?.detail;
      reject(new Error(typeof detail === "string" ? detail : `The video could not be uploaded (${xhr.status}).`));
    };
    xhr.send(form);
  });
}
