import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine as E
from models.configuration import PackConfiguration
from services.simulation_service import run_evaluation


def test_numerical_equivalence_with_baseline_engine():
    for path in ("A", "B", "C"):
        raw_cfg = E.mk(path, Np=3, P=500.0, Ta=35.0, R25=0.022, Td0=50.0)
        raw_res = E.evaluate(raw_cfg)

        app_cfg = PackConfiguration(design_path=path, Np=3, P=500.0, Ta=35.0, r25_mohm=22.0, Td0=50.0)
        _, svc_res = run_evaluation(app_cfg)

        assert abs(raw_res["pk"] - svc_res["pk"]) < 1e-9
        assert abs(raw_res["spr"] - svc_res["spr"]) < 1e-9
        assert abs(raw_res["E"] - svc_res["E"]) < 1e-9
        assert abs(raw_res["minP"] - svc_res["minP"]) < 1e-9
        assert raw_res["bom"] == svc_res["bom"]
        assert abs(raw_res["mass"] - svc_res["mass"]) < 1e-9
        assert abs(raw_res["vol"] - svc_res["vol"]) < 1e-9
