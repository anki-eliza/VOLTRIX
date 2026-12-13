from functools import lru_cache
from typing import Dict, List
import numpy as np

import engine as E
from models.configuration import PackConfiguration
from services.simulation_service import serialize_heatmap


@lru_cache(maxsize=16)
def run_sweep(P: float, Ta: float, R25: float) -> dict:
    candidates = E.sweep(float(P), float(Ta), float(R25))
    feasible = [c for c in candidates if c["feas"]]
    pareto = [c for c in candidates if c["par"]]

    picks: Dict[str, dict] = {}
    if pareto:
        picks["Lowest cost"] = min(pareto, key=lambda r: r["bom"])
        picks["Balanced"] = min(
            pareto,
            key=lambda r: (r["pk"] - 40.0) / 25.0 + r["bom"] / 4500.0 + r["mass"],
        )
        picks["Lowest temperature"] = min(pareto, key=lambda r: r["pk"])

    return {
        "candidates": candidates,
        "feasible_count": len(feasible),
        "pareto_count": len(pareto),
        "picks": picks,
    }


def find_counterfactual(cfg: PackConfiguration, sweep_data: dict) -> dict | None:
    candidates = sweep_data["candidates"]
    feasible = [c for c in candidates if c["feas"]]
    td = 50 if cfg.design_path == "A" else int(cfg.Td0)
    cur = next(
        (
            c
            for c in candidates
            if c["Np"] == cfg.Np and c["p"] == cfg.design_path and c["Td"] == td
        ),
        None,
    )
    if cur and not cur["feas"] and feasible:
        best_fix = min(
            feasible,
            key=lambda fe: (
                int(fe["Np"] != cur["Np"])
                + int(fe["p"] != cur["p"])
                + int(fe["Td"] != cur["Td"]),
                fe["bom"],
            ),
        )
        return {"current": cur, "recommended": best_fix}
    return None


@lru_cache(maxsize=8)
def run_planner(Np: int) -> dict:
    p = E.planner(int(Np))
    return p


def replay_observer_at_step(Np: int, step: int) -> dict:
    p = run_planner(Np)
    c = p["c"]
    H = p["H"]
    k = min(max(0, int(step)), len(H["t"]) - 1)
    N = 4 * Np
    ob = np.full(N, c["Ta"])
    obp = c["Ta"]
    col = np.arange(N) % 4
    for i in range(k + 1):
        q = (H["Ig"][i][col] / Np) ** 2 * c["R25"] * E.arr(ob)
        ob, obp = E.adv(ob, obp, q, c, c["Ta"])
        ob = E.corr(ob, c, p["best"], H["T"][i][p["best"]], [0, 1, 2])

    return {
        "step": k,
        "max_step": len(H["t"]) - 1,
        "t_s": int(H["t"][k]),
        "true_heatmap": serialize_heatmap(c, H["T"][k], p["best"]),
        "est_heatmap": serialize_heatmap(c, ob, p["best"]),
        "max_step_err_K": round(float(np.max(np.abs(H["T"][k] - ob))), 2),
        "true_hot_cell": int(np.argmax(H["T"][k])) + 1,
        "est_hot_cell": int(np.argmax(ob)) + 1,
    }
