import os
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from fastapi import FastAPI, Form, Request
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from models.configuration import DesignPath, PackConfiguration
from routers import (
    comparison,
    conflicts,
    design,
    digital_twin,
    estimator,
    faults,
    hardware,
    optimiser,
    overview,
    risk,
)
from services.session_store import attach_session_cookie, get_config, get_session_id, save_config
from services.simulation_service import ARCH_NAMES, export_simulation_csv

app = FastAPI(
    title="VOLTRIX — Cell-to-System Battery Engineering & Digital Twin",
    description="Python-powered battery design, simulation, optimisation, fault injection, and Digital Twin calibration platform.",
    version="2.0.0",
)

app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


@app.middleware("http")
async def session_cookie_middleware(request: Request, call_next):
    sid = get_session_id(request)
    response = await call_next(request)
    attach_session_cookie(response, sid)
    return response


def base_context(request: Request, active_nav: str, page_title: str) -> dict:
    cfg = get_config(request)
    return {
        "request": request,
        "cfg": cfg,
        "active_nav": active_nav,
        "page_title": page_title,
        "arch_names": ARCH_NAMES,
    }


app.state.templates = templates
app.state.base_context = base_context

app.include_router(overview.router)
app.include_router(design.router)
app.include_router(comparison.router)
app.include_router(optimiser.router)
app.include_router(estimator.router)
app.include_router(risk.router)
app.include_router(faults.router)
app.include_router(conflicts.router)
app.include_router(digital_twin.router)
app.include_router(hardware.router)


@app.get("/", include_in_schema=False)
async def root():
    return RedirectResponse(url="/overview", status_code=302)


@app.get("/favicon.ico", include_in_schema=False)
async def favicon():
    return Response(status_code=204)


@app.post("/api/config")
async def update_global_config(
    request: Request,
    design_path: DesignPath = Form("A"),
    Np: int = Form(3),
    P: float = Form(500.0),
    Ta: float = Form(35.0),
    r25_mohm: float = Form(22.0),
    Td0: float = Form(50.0),
    project_name: str = Form("INR18650-25R Backup Pack (4S)"),
):
    prev = get_config(request)
    cal = prev.calibrated if abs(prev.r25_mohm - r25_mohm) < 1e-6 else False
    updated = PackConfiguration(
        project_name=project_name,
        design_path=design_path,
        Np=Np,
        P=P,
        Ta=Ta,
        r25_mohm=r25_mohm,
        Td0=Td0,
        calibrated=cal,
        custom_sensors=prev.custom_sensors,
    )
    save_config(request, updated)
    if request.headers.get("HX-Request"):
        return HTMLResponse(
            content='<span class="text-xs text-emerald-400 font-mono">Config synced</span>',
            headers={"HX-Trigger": "voltrixConfigUpdated"},
        )
    return RedirectResponse(url=request.headers.get("referer", "/overview"), status_code=303)


@app.get("/api/export/simulation.csv")
async def download_simulation_csv(request: Request):
    cfg = get_config(request)
    csv_text = export_simulation_csv(cfg)
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv",
        headers={
            "Content-Disposition": f'attachment; filename="voltrix_{cfg.design_path}_{cfg.Np}P_sim.csv"'
        },
    )


@app.get("/api/health")
async def health():
    return JSONResponse({"status": "ok", "engine": "python", "version": "2.0.0"})
