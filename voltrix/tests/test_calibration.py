import sys
from pathlib import Path
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from models.configuration import PackConfiguration
from services.calibration_service import (
    run_synthetic_replay_calibration,
    simulate_single_cell_1s1p,
)


def test_synthetic_r25_calibration_recovers_27_mohm():
    cfg = PackConfiguration(design_path="B", Np=3, P=500.0, Ta=35.0, r25_mohm=22.0)
    res = run_synthetic_replay_calibration(cfg)
    assert res["report"].best_r25_mohm == 27.0
    assert res["report"].rmse_after < res["report"].rmse_before


def test_single_cell_1s1p_adapter_consistency():
    mins = np.arange(0, 100, dtype=float)
    curr = np.full(100, 1.1)
    out = simulate_single_cell_1s1p(mins, curr, Ta_C=26.0, R_ohm=0.12, Q_ah=2.2)
    assert len(out["T_C"]) == 100
    assert out["T_C"][-1] > 26.0
    assert out["soc_pct"][-1] < out["soc_pct"][0]
