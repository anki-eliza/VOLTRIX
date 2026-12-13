import math
from typing import Dict, List, Optional, Tuple
import numpy as np
import pandas as pd

import engine as E
from models.configuration import PackConfiguration
from models.simulation_results import CalibrationReport, ErrorMetrics
from services.simulation_service import make_engine_config


def compute_error_metrics(y_true: np.ndarray, y_pred: np.ndarray) -> ErrorMetrics:
    diff = np.asarray(y_pred, dtype=float) - np.asarray(y_true, dtype=float)
    abs_err = np.abs(diff)
    mae = float(np.mean(abs_err))
    rmse = float(np.sqrt(np.mean(diff ** 2)))
    max_ae = float(np.max(abs_err))
    nonzero = np.abs(y_true) > 1e-6
    mape = float(np.mean(abs_err[nonzero] / np.abs(y_true[nonzero])) * 100.0) if np.any(nonzero) else None
    return ErrorMetrics(
        mae=round(mae, 4),
        rmse=round(rmse, 4),
        max_ae=round(max_ae, 4),
        mape_pct=round(mape, 3) if mape is not None else None,
        sample_count=int(len(diff)),
    )


def simulate_single_cell_1s1p(
    sample_min: np.ndarray,
    load_current_A: np.ndarray,
    Ta_C: float,
    R_ohm: float,
    Q_ah: float = 2.2,
    C_th: float = 42.0,
    G_amb: float = 0.085,
) -> dict:
    """
    Lumped 1S1P single-cell digital-twin adapter for 1-minute bench datasets
    (e.g., 2.2 Ah, 3.6 V nominal ICR cell) without altering engine.py's 4S×Np equations.
    """
    n = len(sample_min)
    soc = np.zeros(n)
    ocv_arr = np.zeros(n)
    v_term = np.zeros(n)
    p_w = np.zeros(n)
    e_wh = np.zeros(n)
    temp = np.zeros(n)

    s = 1.0
    T = float(Ta_C)
    energy = 0.0
    dt_s = 60.0

    for i in range(n):
        if i > 0:
            dt_s = max(1.0, float(sample_min[i] - sample_min[i - 1]) * 60.0)
        I = float(load_current_A[i])
        r_eff = float(R_ohm) * float(E.arr(T))
        ocv = float(np.interp(np.clip(s, 0.0, 1.0), E.OS, [2.8, 3.15, 3.35, 3.48, 3.58, 3.72, 3.92, 4.15]))
        vt = ocv - I * r_eff
        pw = vt * I

        soc[i] = s * 100.0
        ocv_arr[i] = ocv
        v_term[i] = vt
        p_w[i] = pw
        e_wh[i] = energy
        temp[i] = T

        # Advance state to next sample
        s = max(0.0, s - (I * dt_s) / (Q_ah * 3600.0))
        energy += (pw * dt_s) / 3600.0
        q_gen = (I ** 2) * r_eff
        dT = (q_gen + G_amb * (Ta_C - T)) / C_th * dt_s
        T = T + dT

    return {
        "sample_min": sample_min.tolist(),
        "soc_pct": soc.tolist(),
        "ocv_V": ocv_arr.tolist(),
        "terminal_voltage_V": v_term.tolist(),
        "power_W": p_w.tolist(),
        "energy_Wh": e_wh.tolist(),
        "T_C": temp.tolist(),
    }


def run_pack_calibration_from_pairs(
    cfg: PackConfiguration,
    pairs: List[Tuple[float, float]],
    provenance_note: str = "Calibration fit on mapped temperature series",
) -> dict:
    c = make_engine_config(cfg)
    M = np.asarray(pairs, dtype=float)
    q = E.calibrate(c, M)
    before_m = compute_error_metrics(q["meas"], q["before"])
    after_m = compute_error_metrics(q["meas"], q["after"])
    report = CalibrationReport(
        mode="pack_4s_np",
        best_r25_mohm=float(q["best"]),
        rmse_before=before_m.rmse,
        rmse_after=after_m.rmse,
        mae_before=before_m.mae,
        mae_after=after_m.mae,
        max_ae_before=before_m.max_ae,
        max_ae_after=after_m.max_ae,
        acceptable_range_mohm=[float(q["lo"]), float(q["hi"])],
        provenance_note=provenance_note,
        channel_metrics={"NTC1_C": after_m},
    )
    return {
        "report": report,
        "t": [int(x) for x in q["t"]],
        "meas": [round(float(x), 3) for x in q["meas"]],
        "before": [round(float(x), 3) for x in q["before"]],
        "after": [round(float(x), 3) for x in q["after"]],
        "fit": [(int(r), round(float(e), 4)) for r, e in q["fit"]],
    }


def run_synthetic_replay_calibration(cfg: PackConfiguration) -> dict:
    c = make_engine_config(cfg)
    h = E.sim(c, R25=0.027, off=1 + 0.1 * np.sin(np.arange(4 * cfg.Np) * 5.3))["H"]
    rng = np.random.default_rng(3)
    M = np.c_[h["t"], h["y"][:, 0] + 0.3 * (rng.random(len(h["t"])) - 0.5)]
    pairs = [(float(r[0]), float(r[1])) for r in M]
    return run_pack_calibration_from_pairs(
        cfg,
        pairs,
        provenance_note="Synthetic software replay (hidden true R25 = 27 mOhm; not experimental bench validation)",
    )


def run_digital_twin_csv_comparison(
    cfg: PackConfiguration,
    df: pd.DataFrame,
    time_col: str,
    temp_col: str,
    volt_col: Optional[str] = None,
    curr_col: Optional[str] = None,
) -> dict:
    """
    Detects whether uploaded CSV is 1S1P single-cell hardware reference or 4S×Np pack log,
    guards against invalid cross-configuration comparisons, aligns timestamps, and calibrates R25.
    """
    is_single_cell = (
        "series_cells_Ns" in df.columns
        and "parallel_cells_Np" in df.columns
        and int(pd.to_numeric(df["series_cells_Ns"], errors="coerce").iloc[0]) == 1
        and int(pd.to_numeric(df["parallel_cells_Np"], errors="coerce").iloc[0]) == 1
    )

    if is_single_cell:
        sample_min = pd.to_numeric(df[time_col], errors="coerce").to_numpy(dtype=float)
        load_i = (
            pd.to_numeric(df[curr_col], errors="coerce").to_numpy(dtype=float)
            if curr_col and curr_col in df.columns
            else pd.to_numeric(df["load_current_A"], errors="coerce").to_numpy(dtype=float)
        )
        t_meas = pd.to_numeric(df[temp_col], errors="coerce").to_numpy(dtype=float)
        ta = float(pd.to_numeric(df["ambient_temperature_C"], errors="coerce").iloc[0]) if "ambient_temperature_C" in df.columns else 26.0
        q_ah = float(pd.to_numeric(df["cell_capacity_Ah"], errors="coerce").iloc[0]) if "cell_capacity_Ah" in df.columns else 2.2
        r_init = float(pd.to_numeric(df["internal_resistance_ohm_pack"], errors="coerce").iloc[0]) if "internal_resistance_ohm_pack" in df.columns else 0.12

        sim_before = simulate_single_cell_1s1p(sample_min, load_i, ta, r_init, Q_ah=q_ah)
        before_temp = np.asarray(sim_before["T_C"], dtype=float)
        before_m = compute_error_metrics(t_meas, before_temp)

        # Grid search R25 in 60..200 mOhm (single-cell identifiable resistance window)
        fit_curve = []
        best_r = r_init * 1000.0
        best_rmse = float("inf")
        best_sim = sim_before
        for r_mohm in range(60, 205, 5):
            cand = simulate_single_cell_1s1p(sample_min, load_i, ta, r_mohm / 1000.0, Q_ah=q_ah)
            rmse_val = compute_error_metrics(t_meas, np.asarray(cand["T_C"], dtype=float)).rmse
            fit_curve.append((r_mohm, rmse_val))
            if rmse_val < best_rmse:
                best_rmse = rmse_val
                best_r = float(r_mohm)
                best_sim = cand

        ok_range = [r for r, e in fit_curve if e <= best_rmse + 0.5]
        after_temp = np.asarray(best_sim["T_C"], dtype=float)
        after_m = compute_error_metrics(t_meas, after_temp)

        channel_metrics: Dict[str, ErrorMetrics] = {temp_col: after_m}
        volt_compare = None
        if volt_col and volt_col in df.columns:
            v_meas = pd.to_numeric(df[volt_col], errors="coerce").to_numpy(dtype=float)
            v_sim = np.asarray(best_sim["terminal_voltage_V"], dtype=float)
            channel_metrics[volt_col] = compute_error_metrics(v_meas, v_sim)
            volt_compare = {
                "meas": [round(float(x), 4) for x in v_meas],
                "before": [round(float(x), 4) for x in sim_before["terminal_voltage_V"]],
                "after": [round(float(x), 4) for x in v_sim],
            }

        report = CalibrationReport(
            mode="single_cell_1s1p",
            best_r25_mohm=best_r,
            rmse_before=before_m.rmse,
            rmse_after=after_m.rmse,
            mae_before=before_m.mae,
            mae_after=after_m.mae,
            max_ae_before=before_m.max_ae,
            max_ae_after=after_m.max_ae,
            acceptable_range_mohm=[float(min(ok_range)), float(max(ok_range))],
            provenance_note="Matched 1S1P single-cell adapter against CSV topology; calibration reduces model residual and does not replace experimental bench validation.",
            channel_metrics=channel_metrics,
        )
        return {
            "report": report,
            "t": [round(float(x), 2) for x in sample_min],
            "time_unit": "min",
            "meas": [round(float(x), 3) for x in t_meas],
            "before": [round(float(x), 3) for x in before_temp],
            "after": [round(float(x), 3) for x in after_temp],
            "residuals": [round(float(m - a), 3) for m, a in zip(t_meas, after_temp)],
            "voltage": volt_compare,
            "fit": fit_curve,
        }

    # Standard 4S×Np pack log calibration via engine.calibrate
    t_vals = pd.to_numeric(df[time_col], errors="coerce").to_numpy(dtype=float)
    if "min" in time_col.lower():
        t_vals = t_vals * 60.0
    y_vals = pd.to_numeric(df[temp_col], errors="coerce").to_numpy(dtype=float)
    pairs = [(float(tv), float(yv)) for tv, yv in zip(t_vals, y_vals) if not (math.isnan(tv) or math.isnan(yv))]
    res = run_pack_calibration_from_pairs(
        cfg,
        pairs,
        provenance_note="Pack 4S×Np grid calibration via engine.calibrate; calibration reduces model residual and does not constitute experimental proof.",
    )
    res["time_unit"] = "s"
    res["residuals"] = [round(float(m - a), 3) for m, a in zip(res["meas"], res["after"])]
    res["voltage"] = None
    return res
