# VOLTRIX FastAPI Deployment Guide

## Local Python Execution
```bash
cd voltrix
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app:app --host 0.0.0.0 --port 8000 --reload
pytest
```

## Vercel Python Serverless Considerations
- `vercel.json` points `@vercel/python` to `app.py` (ASGI FastAPI).
- Plotly charts render client-side via `plotly.js` from FastAPI JSON payloads to avoid bundling the Python `plotly` library inside the 250 MB serverless limit.
- Uploaded CSV files are held in request/session memory (`services/session_store.py`). For multi-instance production persistence, back uploaded files with object storage (Vercel Blob / S3) and offload `planner(Np=5)` or `monte_carlo(n=240)` to a persistent Python worker (Render / Railway / Cloud Run) if execution exceeds Vercel function timeouts.
