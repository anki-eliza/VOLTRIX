import csv
import io
import json
from functools import lru_cache
from typing import Any, Dict, List, Tuple
import numpy as np

import engine as E
from models.configuration import PackConfiguration


def to_json_safe(obj: Any) -> str:
    return json.dumps(
        obj,
        default=lambda o: o.tolist() if isinstance(o, np.ndarray) else (o.item() if hasattr(o, "item") else str(o)),
    )


ARCH_NAMES = {
    "A": "Baseline (plastic holder, 1 corner NTC)",
    "B": "Aluminium spreader, 3 NTCs, derating",
    "C": "PCM-graphite, 3 NTCs, derating",
}

ARCH_COLORS = {"A": "#e8663d", "B": "#0b84d8", "C": "#6b4fc0"}


def make_engine_config(cfg: PackConfiguration, path_override: str | None = None) -> dict:
    path = path_override or cfg.design_path
    kwargs = cfg.to_engine_kwargs()
    if path == "A":
        kwargs["sens"] = None
    return E.mk(path, **kwargs)


def run_evaluation(cfg: PackConfiguration, path_override: str | None = None) -> Tuple[dict, dict]:
    c = make_engine_config(cfg, path_override)
    r = E.evaluate(c)
    return c, r


def serialize_heatmap(c: dict, T_vec: np.ndarray, sens: List[int]) -> dict:
    Z = np.asarray(T_vec, dtype=float).reshape(c["Np"], 4)
    sens_set = set(sens)
    text = [
        [
            f"{i * 4 + j + 1}{' ●' if (i * 4 + j) in sens_set else ''}<br>{Z[i, j]:.1f}°"
            for j in range(4)
        ]
        for i in range(c["Np"])
    ]
    return {
        "z": [[round(float(v), 2) for v in row] for row in Z],
        "text": text,
        "zmin": float(c["Ta"]),
        "zmax": 70.0,
        "np": int(c["Np"]),
    }


def serialize_history(c: dict, r: dict) -> dict:
    H = r["H"]
    t = [int(x) for x in H["t"]]
    mx = [round(float(x), 3) for x in H["mx"]]
    me = [round(float(x), 3) for x in H["me"]]
    ntc1 = [round(float(row[0]), 3) for row in H["y"]]
    ntc_all = [[round(float(v), 3) for v in row] for row in H["y"]]
    peak_idx = int(np.argmax(H["mx"])) if len(H["mx"]) else 0
    peak_T = H["T"][peak_idx] if len(H["T"]) else np.full(4 * c["Np"], c["Ta"])

    # Compute delivered energy and instantaneous power time series cleanly
    dt = E.DT
    e_cum = []
    p_series = []
    running_e = 0.0
    for idx in range(len(t)):
        # Reconstruct power delivered from group currents & voltages or estimator derating factor
        if c["est"]:
            th = me[idx]
            fac = min(1.0, max(0.0, (60.0 - th) / (60.0 - c["Td0"])))
            pw = float(c["P"]) * fac
        else:
            pw = float(c["P"])
        p_series.append(round(pw, 2))
        running_e += pw * dt / 3600.0
        e_cum.append(round(running_e, 3))

    return {
        "t": t,
        "mx": mx,
        "me": me,
        "ntc1": ntc1,
        "ntc_all": ntc_all,
        "power_W": p_series,
        "energy_Wh": e_cum,
        "peak_heatmap": serialize_heatmap(c, peak_T, c["sens"]),
    }


def run_compare(cfg: PackConfiguration) -> Dict[str, dict]:
    out = {}
    for k in ("A", "B", "C"):
        c, r = run_evaluation(cfg, path_override=k)
        out[k] = {
            "config": c,
            "result": r,
            "reqs": E.reqs(c, r),
            "specific_energy": round(r["E"] / r["mass"], 1),
            "cost_per_wh": round(r["bom"] / max(r["E"], 1e-6), 1),
        }
    return out


@lru_cache(maxsize=16)
def _cached_mc(Np: int, P: float, Ta: float, R25: float, Td0: float, path: str, sens_tuple: tuple) -> dict:
    c = E.mk(path, Np=Np, P=P, Ta=Ta, R25=R25, Td0=Td0, sens=list(sens_tuple) if path != "A" else None)
    m = E.monte_carlo(c, n=240)
    return {
        "pk": [round(float(x), 3) for x in m["pk"]],
        "med": round(float(m["med"]), 2),
        "p95": round(float(m["p95"]), 2),
        "mx": round(float(m["mx"]), 2),
        "pex": round(float(m["pex"]), 4),
        "rule_pass": bool(m["p95"] + 5.0 < 60.0),
        "sens": [(k, round(float(v), 3)) for k, v in m["sens"].items()],
    }


def run_monte_carlo(cfg: PackConfiguration) -> Dict[str, dict]:
    out = {}
    for k in ("A", "B", "C"):
        c = make_engine_config(cfg, path_override=k)
        out[k] = _cached_mc(
            c["Np"], c["P"], c["Ta"], c["R25"], c["Td0"], k, tuple(c["sens"])
        )
    return out


def run_fault_experiment(cfg: PackConfiguration, fault_type: str, ntc_index: int, cell_index: int = 5) -> dict:
    c = make_engine_config(cfg, path_override="B")
    clamped_k = min(max(0, ntc_index), len(c["sens"]) - 1)
    clamped_cell = min(max(0, cell_index), 4 * c["Np"] - 1)
    fault = {"type": fault_type, "k": clamped_k, "cell": clamped_cell}

    on = E.sim(c, fault=fault)
    off = E.sim(c, fault=fault, nofdi=True)
    ok = E.sim(c)

    return {
        "on": {
            "pk": round(float(on["pk"]), 2),
            "t": [int(x) for x in on["H"]["t"]],
            "mx": [round(float(x), 3) for x in on["H"]["mx"]],
            "ev": on["ev"],
            "safe": bool(on["pk"] <= 60.0),
        },
        "off": {
            "pk": round(float(off["pk"]), 2),
            "t": [int(x) for x in off["H"]["t"]],
            "mx": [round(float(x), 3) for x in off["H"]["mx"]],
        },
        "ok": {
            "pk": round(float(ok["pk"]), 2),
            "t": [int(x) for x in ok["H"]["t"]],
            "mx": [round(float(x), 3) for x in ok["H"]["mx"]],
        },
    }


def build_traceability_ledger(cfg: PackConfiguration, c: dict, r: dict) -> List[Dict[str, str]]:
    ev_r4 = ("Calibrated ✓" if cfg.calibrated else "Simulated ✓") + "; T-02 planned"
    return [
        {
            "req": "R4",
            "component": f"Design {cfg.design_path} + {len(c['sens'])} NTC",
            "assumption": f"A4 R25 {c['R25']*1000:.1f} mOhm, A7 conductances",
            "model": "Thermal v0.1",
            "result": f"{r['pk']:.1f} °C peak",
            "evidence": ev_r4,
            "status": "Calibrated" if cfg.calibrated else "Simulated (planned bench)",
        },
        {
            "req": "R4",
            "component": "Sensing rule check",
            "assumption": "A7",
            "model": "Sensing",
            "result": f"Sensor {r['sensPk']:.1f} vs true {r['pk']:.1f} °C",
            "evidence": "Simulated ✓; T-03/T-06 planned",
            "status": "Planned bench validation",
        },
        {
            "req": "R5",
            "component": f"Parallel count {cfg.Np}P",
            "assumption": "A1 20 A limit",
            "model": "Electrical v0.1",
            "result": f"{r['Imax']:.1f} A peak",
            "evidence": "Simulated ✓",
            "status": "Simulated",
        },
        {
            "req": "R7",
            "component": "Rapid-charge gate",
            "assumption": "A3 <= 45 °C",
            "model": "Thermal + control",
            "result": f"{r['ch']['pk']:.1f} °C; {r['ch']['min']} min",
            "evidence": "Simulated ✓; T-05 planned",
            "status": "Planned bench validation",
        },
        {
            "req": "R8",
            "component": "Mass and volume",
            "assumption": "A8 PCM data",
            "model": "Mechanical v0.1",
            "result": f"{r['mass']:.2f} kg; {r['vol']:.2f} L",
            "evidence": "Estimate",
            "status": "Estimate",
        },
        {
            "req": "R9",
            "component": "All options",
            "assumption": "A9 placeholder prices",
            "model": "Cost v0.1",
            "result": f"INR {r['bom']:,}",
            "evidence": "Placeholder; quotes needed",
            "status": "Placeholder",
        },
    ]


def export_simulation_csv(cfg: PackConfiguration) -> str:
    c, r = run_evaluation(cfg)
    H = r["H"]
    buf = io.StringIO()
    writer = csv.writer(buf)
    header = ["t_s", "hottest_true_C", "estimator_hottest_C"] + [
        f"NTC{i+1}_C" for i in range(len(c["sens"]))
    ]
    writer.writerow(header)
    for idx in range(len(H["t"])):
        row = [
            int(H["t"][idx]),
            round(float(H["mx"][idx]), 4),
            round(float(H["me"][idx]), 4),
        ] + [round(float(v), 4) for v in H["y"][idx]]
        writer.writerow(row)
    return buf.getvalue()
