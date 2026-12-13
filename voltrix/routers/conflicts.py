from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse

import engine as E
from services.session_store import get_config
from services.simulation_service import build_traceability_ledger, run_evaluation

router = APIRouter(tags=["conflicts"])


@router.get("/conflicts", response_class=HTMLResponse)
async def conflicts_page(request: Request):
    cfg = get_config(request)
    c, r = run_evaluation(cfg)
    conflict_rows = E.conflicts(c, r, cfg.calibrated)
    req_rows = E.reqs(c, r)
    ledger = build_traceability_ledger(cfg, c, r)

    ctx = request.app.state.base_context(request, "conflicts", "Conflict Checker & Traceability")
    ctx.update(
        {
            "c": c,
            "r": r,
            "conflicts": conflict_rows,
            "reqs": req_rows,
            "ledger": ledger,
        }
    )
    return request.app.state.templates.TemplateResponse(request, "conflicts.html", ctx)
