import sys
from pathlib import Path
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import app

client = TestClient(app)


def test_all_module_routes_render_200():
    routes = [
        "/overview",
        "/design",
        "/compare",
        "/optimiser",
        "/estimator",
        "/risk",
        "/faults",
        "/conflicts",
        "/digital-twin",
        "/hardware",
        "/api/health",
    ]
    for route in routes:
        resp = client.get(route)
        assert resp.status_code == 200, f"{route} failed with {resp.status_code}"


def test_csv_export_endpoint():
    resp = client.get("/api/export/simulation.csv")
    assert resp.status_code == 200
    assert "t_s,hottest_true_C" in resp.text
