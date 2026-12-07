"""Every shipped shell script must at least parse (bash -n)."""
import glob
import subprocess
from pathlib import Path

SHELL_DIR = Path(__file__).resolve().parents[1] / "shell"


def test_all_shell_scripts_parse():
    scripts = sorted(glob.glob(str(SHELL_DIR / "*.sh")))
    assert scripts, f"no shell scripts found under {SHELL_DIR}"
    for s in scripts:
        p = subprocess.run(["bash", "-n", s], capture_output=True, text=True)
        assert p.returncode == 0, f"{s} fails bash -n:\n{p.stderr}"
