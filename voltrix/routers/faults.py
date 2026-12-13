from fastapi import APIRouter, Form, Request
from fastapi.responses import HTMLResponse

from models.configuration import FaultType
from services.session_store import get_config
from services.simulation_service import run_fault_experiment, to_json_safe

router = APIRouter(tags=["faults"])

FAULT_LABELS = {
    "open": "NTC open circuit",
    "stuck": "NTC stuck value",
    "drift": "NTC drifting low",
    "cool": "Cooling loss",
    "rrise": "Cell resistance rise ×1.5 (cell 6)",
    "dropout": "Logger dropout",
}


@router.get("/faults", response_class=HTMLResponse)
async def faults_page(request: Request):
    ctx = request.app.state.base_context(request, "faults", "Fault Injection Lab")
    ctx.update(
        {
            "fault_labels": FAULT_LABELS,
            "selected_fault": "open",
            "selected_ntc": 0,
            "selected_cell": 5,
            "fault_res": None,
            "fault_json": "null",
        }
    )
    return request.app.state.templates.TemplateResponse(request, "faults.html", ctx)


@router.post("/faults/inject", response_class=HTMLResponse)
async def faults_inject(
    request: Request,
    fault_type: FaultType = Form("open"),
    ntc_index: int = Form(0),
    cell_index: int = Form(5),
):
    cfg = get_config(request)
    res = run_fault_experiment(cfg, fault_type, ntc_index, cell_index)
    ctx = request.app.state.base_context(request, "faults", "Fault Injection Lab")
    ctx.update(
        {
            "fault_labels": FAULT_LABELS,
            "selected_fault": fault_type,
            "selected_ntc": ntc_index,
            "selected_cell": cell_index,
            "fault_res": res,
            "fault_json": to_json_safe(res),
        }
    )
    return request.app.state.templates.TemplateResponse(request, "faults.html", ctx)
