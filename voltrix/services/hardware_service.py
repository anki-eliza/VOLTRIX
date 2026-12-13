import io
from typing import Any, Dict, List, Optional
import pandas as pd

from models.hardware_data import CHANNEL_PROVENANCE_DEFAULT, HardwareSummaryKPIs
from services.validation_service import validate_hardware_dataframe


def parse_csv_bytes(raw_bytes: bytes, filename: str) -> Dict[str, Any]:
    df = pd.read_csv(io.BytesIO(raw_bytes))
    report = validate_hardware_dataframe(df)
    kpis = compute_hardware_kpis(df)
    provenance = {
        col: CHANNEL_PROVENANCE_DEFAULT.get(col, "Measured" if not col.endswith("_model") else "Model-generated")
        for col in df.columns
    }
    return {
        "filename": filename,
        "df": df,
        "report": report,
        "kpis": kpis,
        "provenance": provenance,
    }


def compute_hardware_kpis(df: pd.DataFrame) -> HardwareSummaryKPIs:
    if df.empty:
        return HardwareSummaryKPIs()

    def first_num(col: str) -> Optional[float]:
        if col not in df.columns:
            return None
        s = pd.to_numeric(df[col], errors="coerce").dropna()
        return round(float(s.iloc[0]), 3) if len(s) else None

    def last_num(col: str) -> Optional[float]:
        if col not in df.columns:
            return None
        s = pd.to_numeric(df[col], errors="coerce").dropna()
        return round(float(s.iloc[-1]), 3) if len(s) else None

    v_col = "terminal_voltage_V_model" if "terminal_voltage_V_model" in df.columns else None
    i_col = "load_current_A" if "load_current_A" in df.columns else None
    t_cols = [c for c in ("T1_C_model", "T2_C_model", "T3_C_model", "T_ntc1") if c in df.columns]

    avg_i = float(pd.to_numeric(df[i_col], errors="coerce").mean()) if i_col else None
    max_i = float(pd.to_numeric(df[i_col], errors="coerce").max()) if i_col else None
    max_t = (
        float(pd.concat([pd.to_numeric(df[c], errors="coerce") for c in t_cols]).max())
        if t_cols
        else None
    )

    ns = first_num("series_cells_Ns")
    np_val = first_num("parallel_cells_Np")
    topo = f"{int(ns)}S{int(np_val)}P" if ns is not None and np_val is not None else "Unknown"
    chem = str(df["chemistry"].iloc[0]) if "chemistry" in df.columns else "Unknown"

    return HardwareSummaryKPIs(
        initial_voltage_V=first_num(v_col) if v_col else None,
        final_voltage_V=last_num(v_col) if v_col else None,
        avg_current_A=round(avg_i, 3) if avg_i is not None else None,
        max_current_A=round(max_i, 3) if max_i is not None else None,
        max_temp_C=round(max_t, 2) if max_t is not None else None,
        final_soc_pct=last_num("soc_pct_model"),
        total_energy_Wh=last_num("energy_Wh_model"),
        sample_count=int(len(df)),
        chemistry=chem,
        topology=topo,
        pack_nominal_voltage_V=first_num("pack_nominal_voltage_V"),
        pack_capacity_Ah=first_num("pack_capacity_Ah"),
        ambient_C=first_num("ambient_temperature_C"),
        resistance_ohm=first_num("internal_resistance_ohm_pack"),
    )


def extract_explorer_payload(
    dataset: Dict[str, Any],
    t_min: Optional[float] = None,
    t_max: Optional[float] = None,
    selected_channels: Optional[List[str]] = None,
) -> dict:
    df: pd.DataFrame = dataset["df"]
    time_col = "sample_min" if "sample_min" in df.columns else ("t_s" if "t_s" in df.columns else df.columns[0])
    times = pd.to_numeric(df[time_col], errors="coerce")
    mask = pd.Series(True, index=df.index)
    if t_min is not None:
        mask &= times >= t_min
    if t_max is not None:
        mask &= times <= t_max
    sub = df[mask]

    numeric_cols = [
        col for col in sub.columns
        if col != time_col and pd.api.types.is_numeric_dtype(sub[col])
    ]
    if selected_channels:
        channels = [c for c in selected_channels if c in sub.columns]
    else:
        channels = numeric_cols

    series = {
        col: [None if pd.isna(v) else round(float(v), 4) for v in pd.to_numeric(sub[col], errors="coerce")]
        for col in channels
    }

    protection = {}
    for flag in ("undervoltage_flag", "overvoltage_flag", "overcurrent_flag", "overtemperature_flag"):
        if flag in sub.columns:
            protection[flag] = [int(v) if pd.notna(v) else 0 for v in sub[flag]]
    if "protection_state_model" in sub.columns:
        protection["protection_state_model"] = [str(v) for v in sub["protection_state_model"]]

    return {
        "time_col": time_col,
        "t": [round(float(v), 3) for v in pd.to_numeric(sub[time_col], errors="coerce")],
        "series": series,
        "protection": protection,
        "available_channels": numeric_cols,
        "provenance": dataset["provenance"],
    }
