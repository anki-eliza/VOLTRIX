from typing import Dict, List, Literal, Optional
from pydantic import BaseModel


class ErrorMetrics(BaseModel):
    mae: float
    rmse: float
    max_ae: float
    mape_pct: Optional[float] = None
    sample_count: int


class CalibrationReport(BaseModel):
    mode: Literal["pack_4s_np", "single_cell_1s1p"]
    best_r25_mohm: float
    rmse_before: float
    rmse_after: float
    mae_before: float
    mae_after: float
    max_ae_before: float
    max_ae_after: float
    acceptable_range_mohm: List[float]
    provenance_note: str
    channel_metrics: Dict[str, ErrorMetrics] = {}
