from typing import List
import pandas as pd

from models.hardware_data import (
    EXPECTED_HARDWARE_COLUMNS,
    HardwareValidationReport,
    ValidationIssue,
)


def validate_hardware_dataframe(df: pd.DataFrame) -> HardwareValidationReport:
    issues: List[ValidationIssue] = []
    cols = list(df.columns)
    missing_cols = [c for c in EXPECTED_HARDWARE_COLUMNS if c not in cols]
    extra_cols = [c for c in cols if c not in EXPECTED_HARDWARE_COLUMNS]

    if missing_cols:
        issues.append(
            ValidationIssue(
                severity="warning",
                category="schema",
                message=f"Missing {len(missing_cols)} standard VOLTRIX columns: {', '.join(missing_cols[:8])}"
                + ("..." if len(missing_cols) > 8 else ""),
            )
        )

    missing_counts = {
        col: int(df[col].isna().sum()) for col in cols if int(df[col].isna().sum()) > 0
    }
    if missing_counts:
        issues.append(
            ValidationIssue(
                severity="error",
                category="completeness",
                message=f"Missing values detected across {len(missing_counts)} columns.",
            )
        )

    dup_records = int(df["record_id"].duplicated().sum()) if "record_id" in df.columns else 0
    if dup_records > 0:
        issues.append(
            ValidationIssue(
                severity="error",
                category="duplicates",
                message=f"{dup_records} duplicate record_id values found.",
            )
        )

    time_col = "sample_min" if "sample_min" in df.columns else ("t_s" if "t_s" in df.columns else None)
    dup_ts = 0
    monotonic = True
    if time_col:
        ts = pd.to_numeric(df[time_col], errors="coerce")
        if ts.isna().any():
            issues.append(
                ValidationIssue(
                    severity="error",
                    category="types",
                    message=f"Non-numeric values found in time column '{time_col}'.",
                )
            )
            monotonic = False
        else:
            dup_ts = int(ts.duplicated().sum())
            monotonic = bool(ts.is_monotonic_increasing)
            if dup_ts > 0:
                issues.append(
                    ValidationIssue(
                        severity="warning",
                        category="time_ordering",
                        message=f"{dup_ts} duplicate timestamps in '{time_col}'.",
                    )
                )
            if not monotonic:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        category="time_ordering",
                        message=f"Timestamps in '{time_col}' are not monotonically non-decreasing.",
                    )
                )

    # Physical range checks
    range_checks = [
        ("terminal_voltage_V_model", 1.5, 60.0, "Voltage out of physical Li-ion pack window (1.5–60 V)"),
        ("soc_pct_model", 0.0, 100.0, "SOC percentage outside 0–100%"),
        ("ambient_temperature_C", -20.0, 70.0, "Ambient temperature outside -20–70 °C"),
        ("T1_C_model", -30.0, 120.0, "T1 outside -30–120 °C"),
    ]
    for col, lo, hi, msg in range_checks:
        if col in df.columns:
            vals = pd.to_numeric(df[col], errors="coerce").dropna()
            if ((vals < lo) | (vals > hi)).any():
                issues.append(ValidationIssue(severity="warning", category="physical_range", message=msg))

    scenarios = (
        sorted(df["scenario_id"].dropna().astype(str).unique().tolist())
        if "scenario_id" in df.columns
        else []
    )
    if len(scenarios) > 1:
        issues.append(
            ValidationIssue(
                severity="info",
                category="scenario",
                message=f"Multiple scenarios detected: {', '.join(scenarios)}.",
            )
        )

    val_statuses = (
        sorted(df["validation_status"].dropna().astype(str).unique().tolist())
        if "validation_status" in df.columns
        else []
    )
    data_sources = (
        sorted(df["data_source"].dropna().astype(str).unique().tolist())
        if "data_source" in df.columns
        else []
    )

    if any(col.endswith("_model") for col in cols):
        issues.append(
            ValidationIssue(
                severity="info",
                category="provenance",
                message="Dataset contains *_model channels; labelled as Model-generated unless mapped to verified raw ESP32 sensor columns.",
            )
        )

    has_errors = any(i.severity == "error" for i in issues)
    return HardwareValidationReport(
        valid=not has_errors,
        row_count=int(len(df)),
        column_count=int(len(cols)),
        missing_columns=missing_cols,
        extra_columns=extra_cols,
        missing_value_counts=missing_counts,
        duplicate_records=dup_records,
        duplicate_timestamps=dup_ts,
        monotonic_time=monotonic,
        scenarios=scenarios,
        validation_status_values=val_statuses,
        data_source_values=data_sources,
        issues=issues,
    )
