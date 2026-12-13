import json
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse

import engine as E
from services.session_store import get_config
from services.simulation_service import run_evaluation, serialize_history, to_json_safe

router = APIRouter(tags=["overview"])


@router.get("/overview", response_class=HTMLResponse)
async def overview_page(request: Request):
    cfg = get_config(request)
    c, r = run_evaluation(cfg)
    req_rows = E.reqs(c, r)
    hist = serialize_history(c, r)

    ctx = request.app.state.base_context(request, "overview", "System Overview")
    ctx.update(
        {
            "c": c,
            "r": r,
            "reqs": req_rows,
            "hist_json": to_json_safe(hist),
            "nominal_voltage_V": 4 * 3.6,
            "pack_capacity_Ah": cfg.Np * 2.5,
            "reqs_ok": sum(1 for _, _, _, s in req_rows if s == "ok"),
            "reqs_warn": sum(1 for _, _, _, s in req_rows if s == "warn"),
            "reqs_bad": sum(1 for _, _, _, s in req_rows if s == "bad"),
        }
    )
    return request.app.state.templates.TemplateResponse(request, "overview.html", ctx)
