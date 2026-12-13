from typing import Dict, List, Literal, Optional
from pydantic import BaseModel


ProvenanceLabel = Literal["Measured", "Model-generated", "Assumed", "Calibrated", "Unavailable"]


EXPECTED_HARDWARE_COLUMNS: List[str] = [
    "record_id", "scenario_id", "sample_min",
    "chemistry", "series_cells_Ns", "parallel_cells_Np",
    "cell_capacity_Ah", "pack_capacity_Ah", "cell_nominal_voltage_V", "pack_nominal_voltage_V",
    "load_current_A", "pack_ocv_V_model", "terminal_voltage_V_model", "power_W_model",
    "soc_pct_model", "energy_Wh_model", "internal_resistance_ohm_pack",
    "ambient_temperature_C", "T1_C_model", "T2_C_model", "T3_C_model",
    "uv_limit_V_assumed", "ov_limit_V_assumed", "oc_limit_A_assumed", "ot_limit_C_assumed",
    "undervoltage_flag", "overvoltage_flag", "overcurrent_flag", "overtemperature_flag",
    "protection_state_model",
    "pack_mass_g_est", "pack_volume_cm3_est", "bom_cost_INR_est",
    "conflict_status", "trace_requirement_id", "validation_status",
    "data_source", "fault_injection", "optimizer_candidate",
]


CHANNEL_PROVENANCE_DEFAULT: Dict[str, ProvenanceLabel] = {
    "load_current_A": "Measured",
    "ambient_temperature_C": "Measured",
    "internal_resistance_ohm_pack": "Assumed",
    "pack_ocv_V_model": "Model-generated",
    "terminal_voltage_V_model": "Model-generated",
    "power_W_model": "Model-generated",
    "soc_pct_model": "Model-generated",
    "energy_Wh_model": "Model-generated",
    "T1_C_model": "Model-generated",
    "T2_C_model": "Model-generated",
    "T3_C_model": "Model-generated",
    "protection_state_model": "Model-generated",
    "uv_limit_V_assumed": "Assumed",
    "ov_limit_V_assumed": "Assumed",
    "oc_limit_A_assumed": "Assumed",
    "ot_limit_C_assumed": "Assumed",
    "pack_mass_g_est": "Assumed",
    "pack_volume_cm3_est": "Assumed",
    "bom_cost_INR_est": "Assumed",
}


class ValidationIssue(BaseModel):
    severity: Literal["error", "warning", "info"]
    category: str
    message: str


class HardwareValidationReport(BaseModel):
    valid: bool
    row_count: int
    column_count: int
    missing_columns: List[str]
    extra_columns: List[str]
    missing_value_counts: Dict[str, int]
    duplicate_records: int
    duplicate_timestamps: int
    monotonic_time: bool
    scenarios: List[str]
    validation_status_values: List[str]
    data_source_values: List[str]
    issues: List[ValidationIssue]


class HardwareSummaryKPIs(BaseModel):
    initial_voltage_V: Optional[float] = None
    final_voltage_V: Optional[float] = None
    avg_current_A: Optional[float] = None
    max_current_A: Optional[float] = None
    max_temp_C: Optional[float] = None
    final_soc_pct: Optional[float] = None
    total_energy_Wh: Optional[float] = None
    sample_count: int = 0
    chemistry: str = "Unknown"
    topology: str = "Unknown"
    pack_nominal_voltage_V: Optional[float] = None
    pack_capacity_Ah: Optional[float] = None
    ambient_C: Optional[float] = None
    resistance_ohm: Optional[float] = None
