import json
from fastapi import APIRouter, Form, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from services.optimisation_service import replay_observer_at_step, run_planner
from services.session_store import get_config, save_config
from services.simulation_service import to_json_safe

router = APIRouter(tags=["estimator"])


@router.get("/estimator", response_class=HTMLResponse)
async def estimator_page(request: Request, run: int = 0, step: int | None = None):
    cfg = get_config(request)
    planner_res = None
    replay_res = None
    best_1based = []
    if run:
        planner_res = run_planner(cfg.Np)
        best_1based = [i + 1 for i in planner_res["best"]]
        default_step = int(len(planner_res["H"]["t"]) * 0.8) if step is None else step
        replay_res = replay_observer_at_step(cfg.Np, default_step)

    ctx = request.app.state.base_context(request, "estimator", "Thermal Estimator")
    ctx.update(
        {
            "planner_res": planner_res,
            "best_1based": best_1based,
            "replay_res": replay_res,
            "replay_json": to_json_safe(replay_res) if replay_res else "null",
        }
    )
    return request.app.state.templates.TemplateResponse(request, "estimator.html", ctx)


@router.post("/estimator/plan", response_class=HTMLResponse)
async def estimator_plan(request: Request):
    cfg = get_config(request)
    planner_res = run_planner(cfg.Np)
    best_1based = [i + 1 for i in planner_res["best"]]
    default_step = int(len(planner_res["H"]["t"]) * 0.8)
    replay_res = replay_observer_at_step(cfg.Np, default_step)

    ctx = request.app.state.base_context(request, "estimator", "Thermal Estimator")
    ctx.update(
        {
            "planner_res": planner_res,
            "best_1based": best_1based,
            "replay_res": replay_res,
            "replay_json": to_json_safe(replay_res),
        }
    )
    return request.app.state.templates.TemplateResponse(request, "estimator.html", ctx)


@router.get("/estimator/replay")
async def estimator_replay_json(request: Request, step: int = Query(0, ge=0)):
    cfg = get_config(request)
    return JSONResponse(replay_observer_at_step(cfg.Np, step))


@router.post("/estimator/apply")
async def estimator_apply(request: Request):
    cfg = get_config(request)
    p = run_planner(cfg.Np)
    save_config(request, cfg.model_copy(update={"custom_sensors": list(p["best"])}))
    return RedirectResponse(url="/design", status_code=303)
