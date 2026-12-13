import json
from fastapi import APIRouter, Form, Request
from fastapi.responses import HTMLResponse

import engine as E
from models.configuration import DesignPath, PackConfiguration
from services.session_store import get_config, save_config
from services.simulation_service import run_evaluation, serialize_history, to_json_safe

router = APIRouter(tags=["design"])


def _design_ctx(request: Request, cfg: PackConfiguration) -> dict:
    c, r = run_evaluation(cfg)
    hist = serialize_history(c, r)
    ctx = request.app.state.base_context(request, "design", "Design Studio")
    ctx.update(
        {
            "c": c,
            "r": r,
            "reqs": E.reqs(c, r),
            "hist_json": to_json_safe(hist),
        }
    )
    return ctx


@router.get("/design", response_class=HTMLResponse)
async def design_page(request: Request):
    cfg = get_config(request)
    return request.app.state.templates.TemplateResponse(request, "design.html", _design_ctx(request, cfg))


@router.post("/design/run", response_class=HTMLResponse)
async def design_run(
    request: Request,
    design_path: DesignPath = Form("A"),
    Np: int = Form(3),
    P: float = Form(500.0),
    Ta: float = Form(35.0),
    r25_mohm: float = Form(22.0),
    Td0: float = Form(50.0),
):
    prev = get_config(request)
    cal = prev.calibrated if abs(prev.r25_mohm - r25_mohm) < 1e-6 else False
    cfg = PackConfiguration(
        project_name=prev.project_name,
        design_path=design_path,
        Np=Np,
        P=P,
        Ta=Ta,
        r25_mohm=r25_mohm,
        Td0=Td0,
        calibrated=cal,
        custom_sensors=prev.custom_sensors,
    )
    save_config(request, cfg)
    return request.app.state.templates.TemplateResponse(request, "design.html", _design_ctx(request, cfg))
