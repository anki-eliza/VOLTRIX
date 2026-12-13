import csv
import io
import json
from typing import Optional
from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.responses import HTMLResponse, PlainTextResponse, RedirectResponse

from services.calibration_service import (
    run_digital_twin_csv_comparison,
    run_synthetic_replay_calibration,
)
from services.hardware_service import parse_csv_bytes
from services.session_store import (
    get_config,
    get_dataset,
    get_twin_result,
    save_config,
    save_dataset,
    save_twin_result,
)
from services.simulation_service import to_json_safe

router = APIRouter(tags=["digital_twin"])

BENCH_PLAN = [
    ("T-01", "Cell DC resistance", "R within 15–30 mΩ"),
    ("T-02", "Single-cell heating", "±3 K, repeats ±1.5 K"),
    ("T-03", "Module spread (2S2P)", "Centre hotter than corner"),
    ("T-04", "Derating logic", "100 % → 0 %, 50–60 °C"),
    ("T-05", "Charge gate", "Stops/tapers before 45 °C"),
    ("T-06", "Estimator check", "Leave-one-out within ±3 K"),
    ("T-07", "Fault detection", "Flagged within 5 samples"),
    ("T-08", "Recalibration", "Residual drops after fit"),
]


def _twin_ctx(request: Request, error: str | None = None) -> dict:
    ds = get_dataset(request)
    twin = get_twin_result(request)
    cols = list(ds["df"].columns) if ds else []
    ctx = request.app.state.base_context(request, "digital_twin", "Digital Twin & Calibration")
    ctx.update(
        {
            "dataset": ds,
            "columns": cols,
            "twin": twin,
            "twin_json": to_json_safe(
                {k: v for k, v in twin.items() if k != "report"} | {"report": twin["report"].model_dump()}
            )
            if twin
            else "null",
            "bench_plan": BENCH_PLAN,
            "error": error,
        }
    )
    return ctx


@router.get("/digital-twin", response_class=HTMLResponse)
async def digital_twin_page(request: Request):
    return request.app.state.templates.TemplateResponse(request, "digital_twin.html", _twin_ctx(request))


@router.post("/digital-twin/replay", response_class=HTMLResponse)
async def digital_twin_replay(request: Request):
    cfg = get_config(request)
    res = run_synthetic_replay_calibration(cfg)
    save_twin_result(request, res)
    return request.app.state.templates.TemplateResponse(request, "digital_twin.html", _twin_ctx(request))


@router.post("/digital-twin/upload", response_class=HTMLResponse)
async def digital_twin_upload(
    request: Request,
    file: Optional[UploadFile] = File(default=None),
    time_col: str = Form("sample_min"),
    temp_col: str = Form("T1_C_model"),
    volt_col: str = Form("terminal_voltage_V_model"),
    curr_col: str = Form("load_current_A"),
):
    cfg = get_config(request)
    if file is not None and file.filename:
        raw = await file.read()
        ds = parse_csv_bytes(raw, file.filename)
        save_dataset(request, ds)
    else:
        ds = get_dataset(request)

    if ds is None:
        return request.app.state.templates.TemplateResponse(
            request,
            "digital_twin.html",
            _twin_ctx(request, error="Please upload an ESP32 / hardware CSV file first."),
        )

    df = ds["df"]
    t_c = time_col if time_col in df.columns else ("sample_min" if "sample_min" in df.columns else df.columns[0])
    y_c = temp_col if temp_col in df.columns else ("T1_C_model" if "T1_C_model" in df.columns else df.columns[1])
    res = run_digital_twin_csv_comparison(
        cfg,
        df,
        time_col=t_c,
        temp_col=y_c,
        volt_col=volt_col if volt_col in df.columns else None,
        curr_col=curr_col if curr_col in df.columns else None,
    )
    save_twin_result(request, res)
    return request.app.state.templates.TemplateResponse(request, "digital_twin.html", _twin_ctx(request))


@router.post("/digital-twin/apply-r25")
async def digital_twin_apply_r25(request: Request, best_r25_mohm: float = Form(...)):
    cfg = get_config(request)
    clamped = min(35.0, max(12.0, float(best_r25_mohm)))
    save_config(request, cfg.model_copy(update={"r25_mohm": clamped, "calibrated": True}))
    return RedirectResponse(url="/digital-twin", status_code=303)


@router.get("/digital-twin/export.csv")
async def digital_twin_export_csv(request: Request):
    twin = get_twin_result(request)
    if not twin:
        return PlainTextResponse("No calibration run available.", status_code=404)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["time", "measured_C", "before_fit_C", "after_fit_C", "residual_C"])
    for t, m, b, a, r in zip(
        twin["t"], twin["meas"], twin["before"], twin["after"], twin["residuals"]
    ):
        w.writerow([t, m, b, a, r])
    return PlainTextResponse(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="voltrix_digital_twin_calibration.csv"'},
    )
