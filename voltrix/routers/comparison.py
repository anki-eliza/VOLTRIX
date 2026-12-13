import json
from typing import List
from fastapi import APIRouter, Query, Request
from fastapi.responses import HTMLResponse

from services.session_store import get_config
from services.simulation_service import ARCH_COLORS, ARCH_NAMES, run_compare, to_json_safe

router = APIRouter(tags=["compare"])


@router.get("/compare", response_class=HTMLResponse)
async def compare_page(
    request: Request,
    selected: List[str] = Query(default=["A", "B", "C"]),
):
    cfg = get_config(request)
    sel = [s for s in selected if s in ("A", "B", "C")] or ["A", "B", "C"]
    comp = run_compare(cfg)

    chart_payload = {
        "archs": sel,
        "colors": [ARCH_COLORS[k] for k in sel],
        "pk": [round(float(comp[k]["result"]["pk"]), 2) for k in sel],
        "ch_pk": [round(float(comp[k]["result"]["ch"]["pk"]), 2) for k in sel],
        "bom": [int(comp[k]["result"]["bom"]) for k in sel],
        "mass": [round(float(comp[k]["result"]["mass"]), 3) for k in sel],
    }

    ctx = request.app.state.base_context(request, "compare", "Design Comparison")
    ctx.update(
        {
            "comp": comp,
            "selected_archs": sel,
            "arch_names": ARCH_NAMES,
            "chart_json": to_json_safe(chart_payload),
        }
    )
    return request.app.state.templates.TemplateResponse(request, "comparison.html", ctx)
