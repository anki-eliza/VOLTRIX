from typing import List, Literal, Optional
from pydantic import BaseModel, Field


DesignPath = Literal["A", "B", "C"]
FaultType = Literal["open", "stuck", "drift", "cool", "rrise", "dropout"]


class PackConfiguration(BaseModel):
    project_name: str = Field(default="INR18650-25R Backup Pack (4S)", max_length=80)
    design_path: DesignPath = "A"
    Np: int = Field(default=3, ge=2, le=5)
    P: float = Field(default=500.0, ge=100.0, le=800.0)
    Ta: float = Field(default=35.0, ge=15.0, le=45.0)
    r25_mohm: float = Field(default=22.0, ge=12.0, le=35.0)
    Td0: float = Field(default=50.0, ge=45.0, le=55.0)
    calibrated: bool = False
    custom_sensors: Optional[List[int]] = None

    def to_engine_kwargs(self) -> dict:
        return {
            "Np": self.Np,
            "P": float(self.P),
            "Ta": float(self.Ta),
            "R25": float(self.r25_mohm) / 1000.0,
            "Td0": float(self.Td0),
            "sens": self.custom_sensors if self.design_path != "A" else None,
        }


class FaultRequest(BaseModel):
    fault_type: FaultType = "open"
    ntc_index: int = Field(default=0, ge=0, le=2)
    cell_index: int = Field(default=5, ge=0, le=19)
