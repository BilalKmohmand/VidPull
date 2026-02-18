import os
import re
import time
import uuid
import threading
from dataclasses import dataclass, asdict
from typing import Any, Dict, Optional

from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS

import yt_dlp


APP_HOST = os.environ.get("VIDPULL_HOST", "0.0.0.0")
APP_PORT = int(os.environ.get("VIDPULL_PORT", "5001"))
DOWNLOAD_DIR = os.environ.get(
    "VIDPULL_DOWNLOAD_DIR",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "downloads"),
)

JOB_TTL_SECONDS = int(os.environ.get("VIDPULL_JOB_TTL_SECONDS", str(2 * 60 * 60)))
MAX_CONCURRENT_DOWNLOADS = int(os.environ.get("VIDPULL_MAX_CONCURRENT", "1"))
RATE_LIMIT_PER_MINUTE = int(os.environ.get("VIDPULL_RATE_LIMIT_PER_MINUTE", "12"))


app = Flask(__name__)
CORS(app)

os.makedirs(DOWNLOAD_DIR, exist_ok=True)


@dataclass
class Job:
    job_id: str
    status: str  # queued|downloading|processing|done|error
    progress: int
    title: str
    filename: str
    error: str
    created_at: float
    updated_at: float


_jobs: Dict[str, Job] = {}
_jobs_lock = threading.Lock()

_download_sema = threading.Semaphore(MAX_CONCURRENT_DOWNLOADS)

_rate_lock = threading.Lock()
_rate_state: Dict[str, list[float]] = {}


def _now() -> float:
    return time.time()


def _client_ip() -> str:
    # Basic; works for localhost. If behind a proxy, you'd want X-Forwarded-For handling.
    return request.remote_addr or "unknown"


def _rate_limit_ok(ip: str) -> bool:
    cutoff = _now() - 60.0
    with _rate_lock:
        lst = _rate_state.get(ip, [])
        lst = [t for t in lst if t >= cutoff]
        if len(lst) >= RATE_LIMIT_PER_MINUTE:
            _rate_state[ip] = lst
            return False
        lst.append(_now())
        _rate_state[ip] = lst
        return True


def _safe_filename(name: str) -> str:
    name = name.strip() or "download"
    name = re.sub(r"[^a-zA-Z0-9._ -]+", "", name)
    name = re.sub(r"\s+", " ", name).strip()
    return name[:120]


def _job_to_json(job: Job) -> Dict[str, Any]:
    d = asdict(job)
    # Keep frontend contract small
    return {
        "job_id": d["job_id"],
        "status": d["status"],
        "progress": d["progress"],
        "title": d["title"],
        "filename": d["filename"],
        "error": d["error"],
    }


def _extract_info(url: str) -> dict:
    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        return ydl.extract_info(url, download=False)


def _available_qualities(info: dict) -> list[str]:
    # The UI only wants 1080p/720p/360p plus audio.
    wanted = [1080, 720, 360]
    found: set[int] = set()

    for f in info.get("formats", []) or []:
        h = f.get("height")
        if isinstance(h, int) and h in wanted:
            found.add(h)

    qualities: list[str] = []
    for h in wanted:
        if h in found:
            qualities.append(f"{h}p")

    if not qualities:
        qualities = ["720p", "360p"]

    return qualities


def _create_job() -> Job:
    jid = str(uuid.uuid4())
    t = _now()
    return Job(
        job_id=jid,
        status="queued",
        progress=0,
        title="",
        filename="",
        error="",
        created_at=t,
        updated_at=t,
    )


def _update_job(job_id: str, **kwargs: Any) -> None:
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job:
            return
        for k, v in kwargs.items():
            setattr(job, k, v)
        job.updated_at = _now()


def _pick_format(quality: str, container: str) -> str:
    # yt-dlp format selector
    # Prefer MP4/H.264 streams when mp4 requested.
    if quality == "audio":
        return "bestaudio/best"

    try:
        height = int(quality.replace("p", ""))
    except Exception:
        height = 720

    if container == "mp4":
        return (
            f"bestvideo[ext=mp4][height<={height}]+bestaudio[ext=m4a]/"
            f"best[ext=mp4][height<={height}]/best[height<={height}]"
        )

    # webm
    return (
        f"bestvideo[ext=webm][height<={height}]+bestaudio[ext=webm]/"
        f"best[ext=webm][height<={height}]/best[height<={height}]"
    )


def _download_worker(job_id: str, url: str, quality: str, container: str) -> None:
    acquired = _download_sema.acquire(timeout=1)
    if not acquired:
        _update_job(job_id, status="error", error="Server busy. Try again.")
        return

    try:
        info = _extract_info(url)
        title = info.get("title") or "download"
        safe_title = _safe_filename(title)

        if quality == "audio":
            out_ext = "mp3"
        else:
            out_ext = container

        # Keep filename stable and URL-safe enough for /file/<filename>
        final_name = f"{safe_title}__{job_id[:8]}.{out_ext}"
        outtmpl = os.path.join(DOWNLOAD_DIR, final_name)

        def hook(d: dict) -> None:
            st = d.get("status")
            if st == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                downloaded = d.get("downloaded_bytes") or 0
                pct = 0
                if total:
                    pct = int(min(98, (downloaded / total) * 100))
                _update_job(job_id, status="downloading", progress=pct)
            elif st == "finished":
                _update_job(job_id, status="processing", progress=99)

        ydl_opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "progress_hooks": [hook],
            "outtmpl": outtmpl,
            "overwrites": True,
            "format": _pick_format(quality, container),
            # Use ffmpeg for merging/conversion if available
            "merge_output_format": container if quality != "audio" else None,
            "postprocessors": [],
        }

        if quality == "audio":
            ydl_opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": "192",
                }
            ]

        _update_job(job_id, title=title, filename=final_name)

        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            ydl.download([url])

        _update_job(job_id, status="done", progress=100)

    except Exception as e:
        _update_job(job_id, status="error", error=str(e))

    finally:
        _download_sema.release()


def _cleanup_loop() -> None:
    while True:
        try:
            cutoff = _now() - JOB_TTL_SECONDS

            # Remove old files
            for fname in os.listdir(DOWNLOAD_DIR):
                fpath = os.path.join(DOWNLOAD_DIR, fname)
                try:
                    st = os.stat(fpath)
                    if st.st_mtime < cutoff and os.path.isfile(fpath):
                        os.remove(fpath)
                except Exception:
                    pass

            # Remove old jobs
            with _jobs_lock:
                to_del = [jid for jid, j in _jobs.items() if j.updated_at < cutoff]
                for jid in to_del:
                    del _jobs[jid]

        except Exception:
            pass

        time.sleep(60)


threading.Thread(target=_cleanup_loop, daemon=True).start()


@app.get("/")
def root():
    return jsonify({"ok": True, "service": "vidpull-backend"})


@app.post("/info")
def info():
    ip = _client_ip()
    if not _rate_limit_ok(ip):
        return jsonify({"error": "Rate limit exceeded. Try again in a minute."}), 429

    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    if not url:
        return jsonify({"error": "Missing url"}), 400

    try:
        inf = _extract_info(url)
        return jsonify(
            {
                "title": inf.get("title") or "",
                "channel": inf.get("uploader") or inf.get("channel") or "",
                "duration": inf.get("duration") or 0,
                "thumbnail": inf.get("thumbnail") or "",
                "formats": _available_qualities(inf),
            }
        )
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.post("/download")
def download():
    ip = _client_ip()
    if not _rate_limit_ok(ip):
        return jsonify({"error": "Rate limit exceeded. Try again in a minute."}), 429

    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    quality = (data.get("quality") or "720p").strip()
    container = (data.get("format") or "mp4").strip()

    if not url:
        return jsonify({"error": "Missing url"}), 400

    if quality not in {"1080p", "720p", "360p", "audio"}:
        return jsonify({"error": "Invalid quality"}), 400

    if container not in {"mp4", "webm"}:
        return jsonify({"error": "Invalid format"}), 400

    job = _create_job()
    with _jobs_lock:
        _jobs[job.job_id] = job

    t = threading.Thread(target=_download_worker, args=(job.job_id, url, quality, container), daemon=True)
    t.start()

    return jsonify({"job_id": job.job_id})


@app.get("/status/<job_id>")
def status(job_id: str):
    with _jobs_lock:
        job = _jobs.get(job_id)

    if not job:
        return jsonify({"status": "error", "error": "Unknown job id"}), 404

    return jsonify(_job_to_json(job))


@app.get("/file/<path:filename>")
def file(filename: str):
    # Only serve files from the download directory
    return send_from_directory(DOWNLOAD_DIR, filename, as_attachment=True)


if __name__ == "__main__":
    app.run(host=APP_HOST, port=APP_PORT, debug=True)
