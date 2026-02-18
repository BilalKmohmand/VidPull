# VidPull Backend (Local)

This backend powers the `vidpull-frontend.html` UI and runs on `http://localhost:5000`.

## Setup

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Run

```bash
python app.py
```

## API

- `POST /info` `{ url }`
- `POST /download` `{ url, quality, format }`
- `GET /status/<job_id>`
- `GET /file/<filename>`
