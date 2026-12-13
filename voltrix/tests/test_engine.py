import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine as E


def test_architectures_and_thermal_model():
    for path in ("A", "B", "C"):
        c = E.mk(path, Np=3, P=500.0, Ta=35.0, R25=0.022, Td0=50.0)
        r = E.evaluate(c)
        assert r["E"] > 0
        assert r["pk"] > 35.0
        assert r["bom"] > 0
        assert r["mass"] > 0
        assert r["vol"] > 0
        assert len(E.reqs(c, r)) == 10
        assert len(E.conflicts(c, r, False)) == 7


def test_optimiser_sweep_and_pareto():
    out = E.sweep(500.0, 35.0, 0.022)
    assert len(out) == 28
    assert any(x["feas"] for x in out)
    assert any(x["par"] for x in out)


def test_sensor_planner_and_observer():
    p = E.planner(3)
    assert len(p["best"]) == 3
    assert p["err"] <= p["corner_err"]


def test_monte_carlo_and_fdi():
    c = E.mk("B", Np=3, P=500.0, Ta=35.0, R25=0.022, Td0=50.0)
    mc = E.monte_carlo(c, n=240)
    assert len(mc["pk"]) == 240
    assert mc["p95"] >= mc["med"]
    faulted = E.sim(c, fault={"type": "open", "k": 0, "cell": 5})
    assert len(faulted["ev"]) >= 1
