"""Run every invariant separately so a first counterexample cannot hide another."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument("--engine", default="everystate", help="path to EveryState 0.4.2")
parser.add_argument("--record", action="store_true", help="write the observed results to results.json")
args = parser.parse_args()
catalog = json.loads((root / "catalog.json").read_text())
results = []
with tempfile.TemporaryDirectory() as scratch:
    for name, model in catalog.items():
        spec = root / "models" / (name + ".tla")
        for kind, checks in (("INVARIANT", ["TypeOK", *model["invariants"]]), ("PROPERTY", model["properties"])):
            for check in checks:
                cfg = Path(scratch) / (name + ".cfg")
                cfg.write_text(f"SPECIFICATION Spec\n{kind} {check}\nCHECK_DEADLOCK FALSE\n")
                proc = subprocess.run([args.engine, "-json", "-config", str(cfg), str(spec)], capture_output=True, text=True)
                if proc.returncode not in (0, 12, 13):
                    raise SystemExit(f"{name}.{check}: {proc.returncode}\n{proc.stdout}\n{proc.stderr}")
                result = json.loads(proc.stdout.strip().splitlines()[-1])
                rows = {"model": name, "check": check, "exit": proc.returncode,
                        **{k: v for k, v in result.items() if k in ("status", "generated", "distinct", "depth", "trace")}}
                results.append(rows)
                print(f"{name}.{check}  {result['status']}  {result.get('distinct')} states")
if any(row["exit"] for row in results):
    raise SystemExit("A current model violated an invariant or progress guarantee; see the checks above.")
if args.record:
    (root / "results.json").write_text(json.dumps(results, indent=2) + "\n")
else:
    expected = json.loads((root / "results.json").read_text())
    if [(r["model"], r["check"], r["status"]) for r in results] != [(r["model"], r["check"], r["status"]) for r in expected]:
        raise SystemExit("Outcomes differ from the recorded audit.")
