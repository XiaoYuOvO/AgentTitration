import sys
from pathlib import Path

FIRMWARE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(FIRMWARE), str(FIRMWARE / "tools")]
