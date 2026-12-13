import json
from typing import List, Optional
from fastapi import APIRouter, File, Query, Request, UploadFile
from fastapi.responses import HTMLResponse, PlainTextResponse

from services.hardware_service import extract_explorer_payload, parse_csv_bytes
from services.session_store import get_dataset, save_dataset
from services.simulation_service import to_json_safe

router = APIRouter(tags=["hardware"])


def _hardware_ctx(
    request: Request,
    t_min: Optional[float] = None,
    t_max: Optional[float] = None,
    channels: Optional[List[str]] = None,
    error: Optional[str] = None,
) -> dict:
    ds = get_dataset(request)
    explorer = extract_explorer_payload(ds, t_min=t_min, t_max=t_max, selected_channels=channels) if ds else None
    ctx = request.app.state.base_context(request, "hardware", "Hardware Data Explorer")
    ctx.update(
        {
            "dataset": ds,
            "explorer": explorer,
            "explorer_json": to_json_safe(explorer) if explorer else "null",
            "t_min": t_min,
            "t_max": t_max,
            "error": error,
        }
    )
    return ctx


@router.get("/hardware", response_class=HTMLResponse)
async def hardware_page(
    request: Request,
    t_min: Optional[float] = Query(default=None),
    t_max: Optional[float] = Query(default=None),
    channels: Optional[List[str]] = Query(default=None),
):
    return request.app.state.templates.TemplateResponse(
        request, "hardware.html", _hardware_ctx(request, t_min=t_min, t_max=t_max, channels=channels)
    )


@router.post("/hardware/upload", response_class=HTMLResponse)
async def hardware_upload(request: Request, file: UploadFile = File(...)):
    if not file.filename:
        return request.app.state.templates.TemplateResponse(
            request, "hardware.html", _hardware_ctx(request, error="No CSV file selected.")
        )
    raw = await file.read()
    try:
        ds = parse_csv_bytes(raw, file.filename)
        save_dataset(request, ds)
    except Exception as exc:
        return request.app.state.templates.TemplateResponse(
            request, "hardware.html", _hardware_ctx(request, error=f"CSV parse failed: {exc}")
        )
    return request.app.state.templates.TemplateResponse(request, "hardware.html", _hardware_ctx(request))


@router.get("/hardware/export.csv")
async def hardware_export(request: Request):
    ds = get_dataset(request)
    if not ds:
        return PlainTextResponse("No hardware dataset loaded.", status_code=404)
    csv_data = ds["df"].to_csv(index=False)
    return PlainTextResponse(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{ds["filename"]}"'},
    )
