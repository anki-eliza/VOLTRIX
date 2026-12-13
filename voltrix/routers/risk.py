from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse

from services.session_store import get_config
from services.simulation_service import run_monte_carlo, to_json_safe

router = APIRouter(tags=["risk"])


@router.get("/risk", response_class=HTMLResponse)
async def risk_page(request: Request, run: int = 0):
    cfg = get_config(request)
    mc = run_monte_carlo(cfg) if run else None
    ctx = request.app.state.base_context(request, "risk", "Monte Carlo Risk Analysis")
    ctx.update({"mc": mc, "mc_json": to_json_safe(mc) if mc else "null"})
    return request.app.state.templates.TemplateResponse(request, "risk.html", ctx)


@router.post("/risk/run", response_class=HTMLResponse)
async def risk_run(request: Request):
    cfg = get_config(request)
    mc = run_monte_carlo(cfg)
    ctx = request.app.state.base_context(request, "risk", "Monte Carlo Risk Analysis")
    ctx.update({"mc": mc, "mc_json": to_json_safe(mc)})
    return request.app.state.templates.TemplateResponse(request, "risk.html", ctx)
