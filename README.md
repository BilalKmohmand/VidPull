# VidPull

Local YouTube downloader UI (React/Vite) + Flask API (yt-dlp).

## Structure

- `backend/` Flask API server
- `web/` React + Vite frontend

## Prereqs

- Python 3
- Node.js + npm
- (Recommended) FFmpeg installed for merging streams / MP3 extraction

## Run (dev)

### 1) Backend

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

Backend runs on `http://127.0.0.1:5001` by default.

### 2) Frontend

```bash
cd web
npm install
npm run dev
```

Frontend runs on `http://localhost:5173` and proxies API requests to the backend.
