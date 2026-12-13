import sys
from pathlib import Path
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from models.hardware_data import EXPECTED_HARDWARE_COLUMNS
from services.validation_service import validate_hardware_dataframe


def test_hardware_validation_detects_missing_and_duplicates():
    df = pd.DataFrame(
        {
            "record_id": [1, 1],
            "scenario_id": ["S01", "S01"],
            "sample_min": [1, 0],
            "terminal_voltage_V_model": [3.9, 3.8],
        }
    )
    report = validate_hardware_dataframe(df)
    assert not report.valid
    assert report.duplicate_records == 1
    assert not report.monotonic_time
    assert len(report.missing_columns) == len(EXPECTED_HARDWARE_COLUMNS) - 4
