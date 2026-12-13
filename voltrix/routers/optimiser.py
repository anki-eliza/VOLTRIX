import json
from fastapi import APIRouter, Form, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from models.configuration import DesignPath
from services.optimisation_service import find_counterfactual, run_sweep
from services.session_store import get_config, save_config
from services.simulation_service import to_json_safe

router = APIRouter(tags=["optimiser"])


@router.get("/optimiser", response_class=HTMLResponse)
async def optimiser_page(request: Request, run: int = 0):
    cfg = get_config(request)
    sweep_data = None
    counterfactual = None
    if run:
        sweep_data = run_sweep(cfg.P, cfg.Ta, cfg.r25_mohm / 1000.0)
        counterfactual = find_counterfactual(cfg, sweep_data)

    ctx = request.app.state.base_context(request, "optimiser", "Design Optimiser")
    ctx.update(
        {
            "sweep_data": sweep_data,
            "counterfactual": counterfactual,
            "sweep_json": to_json_safe(sweep_data) if sweep_data else "null",
        }
    )
    return request.app.state.templates.TemplateResponse(request, "optimiser.html", ctx)


@router.post("/optimiser/sweep", response_class=HTMLResponse)
async def optimiser_sweep(request: Request):
    cfg = get_config(request)
    sweep_data = run_sweep(cfg.P, cfg.Ta, cfg.r25_mohm / 1000.0)
    counterfactual = find_counterfactual(cfg, sweep_data)

    ctx = request.app.state.base_context(request, "optimiser", "Design Optimiser")
    ctx.update(
        {
            "sweep_data": sweep_data,
            "counterfactual": counterfactual,
            "sweep_json": to_json_safe(sweep_data),
        }
    )
    return request.app.state.templates.TemplateResponse(request, "optimiser.html", ctx)


@router.post("/optimiser/apply")
async def optimiser_apply(
    request: Request,
    design_path: DesignPath = Form(...),
    Np: int = Form(...),
    Td0: float = Form(...),
):
    cfg = get_config(request)
    updated = cfg.model_copy(update={"design_path": design_path, "Np": Np, "Td0": Td0})
    save_config(request, updated)
    return RedirectResponse(url="/design", status_code=303)
