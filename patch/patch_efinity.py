#!/usr/bin/env python3
r"""Apply the in-Efinity vendor patches documented in efinity_bug.md to
a local Efinity install tree.

Two patches:

  1. pgm\bin\efx_pgm\hiftdi\jtag.py
     Add `init=None` to JtagController.configure() and
     JtagEngine.configure() so the two-arg call in
     debugger\bin\efx_dbg\jcf.py:846 doesn't TypeError on FTDIBUS-bound
     devices.  (efinity_bug.md §1)

  2. debugger\rtl\LogicN\fifo_with_read.v
     Make the PIPE=0 branch fully combinational on the data path
     (din_p3 = din instead of din_p3 = din_p2), removing the 1-cycle
     data-vs-push offset that otherwise causes BASIC-capture-mode
     samples to be one cycle stale.  (efinity_bug.md §2.2)

Run this ONCE per Efinity install and you don't need patch_debug_top.py
in your per-project gen_debug.bat any more — every freshly generated
debug_top.v will already include the fix.

Default `--efinity-root` is $EFINITY_HOME or C:\SW\Efinity\2025.2.

Properties:
  - Idempotent.  Re-running on an already-patched file is a no-op.
  - Backs up each target the first time it patches.
  - Loud on divergence: exits 1 if a signature doesn't match either
    the vendor or patched form (= Efinity version skew).
  - --dry-run / --unpatch.

Usage:
    python patch_efinity.py
    python patch_efinity.py --efinity-root D:\Efinity\2025.2
    python patch_efinity.py --dry-run
    python patch_efinity.py --unpatch
"""
from __future__ import annotations
import argparse, os, shutil, sys
from pathlib import Path
from typing import NamedTuple

DEFAULT_EFINITY_HOME = os.environ.get("EFINITY_HOME", r"C:\SW\Efinity\2025.2")

BACKUP_SUFFIX = ".bak.efinity_patch"


# ---------------------------------------------------------------------------
# Patch definitions
# ---------------------------------------------------------------------------
class Rule(NamedTuple):
    name: str
    vendor: str
    patched: str


class Target(NamedTuple):
    rel: Path                       # path relative to --efinity-root
    rules: list[Rule]               # one or more patches to apply in order
    backup_suffix: str = BACKUP_SUFFIX


# §1: hiftdi/jtag.py — add init=None
JTAG_PY_RULES = [
    Rule(
        "JtagController.configure",
        vendor=(
            "    def configure(self, url: str) -> None:\n"
            '        """Configure the FTDI interface as a JTAG controller"""\n'
            "        self._ftdi.open_mpsse_from_url(\n"
        ),
        patched=(
            "    def configure(self, url: str, init=None) -> None:\n"
            '        """Configure the FTDI interface as a JTAG controller"""\n'
            "        self._ftdi.open_mpsse_from_url(\n"
        ),
    ),
    Rule(
        "JtagEngine.configure",
        vendor=(
            "    def configure(self, url: str) -> None:\n"
            '        """Configure the FTDI interface as a JTAG controller"""\n'
            "        self._ctrl.configure(url)\n"
        ),
        patched=(
            "    def configure(self, url: str, init=None) -> None:\n"
            '        """Configure the FTDI interface as a JTAG controller"""\n'
            "        self._ctrl.configure(url, init)\n"
        ),
    ),
]

# §2.2: LogicN/fifo_with_read.v — combinational data path in PIPE=0 branch
FIFO_WITH_READ_RULES = [
    Rule(
        "fifo_with_read PIPE=0 combinational",
        vendor=(
            "        end else begin\n"
            "            always @(posedge clk) begin\n"
            "                din_p2 <= din;\n"
            "            end\n"
            "            always @(*) begin\n"
            "                din_p3 = din_p2;\n"
            "                push_p2 = push;\n"
            "                pop_p2 = pop;\n"
            "            end\n"
            "        end\n"
        ),
        patched=(
            "        end else begin\n"
            "            // EFINITY 2025.2 BUG WORKAROUND (efinity_bug.md §2.2):\n"
            "            // align data and push paths combinationally so capture_enable[T]\n"
            "            // writes din[T] (not din[T-1]).\n"
            "            always @(*) begin\n"
            "                din_p2 = din;\n"
            "                din_p3 = din;\n"
            "                push_p2 = push;\n"
            "                pop_p2 = pop;\n"
            "            end\n"
            "        end\n"
        ),
    ),
]

TARGETS = [
    Target(Path("pgm") / "bin" / "efx_pgm" / "hiftdi" / "jtag.py", JTAG_PY_RULES),
    Target(Path("debugger") / "rtl" / "LogicN" / "fifo_with_read.v", FIFO_WITH_READ_RULES),
]


# ---------------------------------------------------------------------------
def apply_rule(text: str, rule: Rule) -> tuple[str, str]:
    """Apply one rule.  Returns (new_text, 'patched'|'already'|'missing')."""
    if rule.patched in text:
        return text, "already"
    if rule.vendor in text:
        return text.replace(rule.vendor, rule.patched, 1), "patched"
    return text, "missing"


def process_one(root: Path, target: Target, dry_run: bool) -> int:
    """Returns 0 on success/no-op, 1 if any rule's pattern is missing,
    -1 if the target file itself is absent (skip silently)."""
    path = root / target.rel
    if not path.is_file():
        print(f"skip: {path} — not present in this Efinity install")
        return -1

    text = path.read_text(encoding="utf-8", errors="surrogateescape")
    new_text = text
    statuses = []
    for rule in target.rules:
        new_text, st = apply_rule(new_text, rule)
        statuses.append(st)
        print(f"  {rule.name:40s} {st}")

    if "missing" in statuses:
        print(f"  ERROR: a signature did not match in {path}", file=sys.stderr)
        return 1

    if all(s == "already" for s in statuses):
        return 0     # no-op

    if dry_run:
        return 0

    backup = Path(str(path) + target.backup_suffix)
    if not backup.is_file():
        shutil.copyfile(path, backup)
        print(f"  backup -> {backup}")
    path.write_text(new_text, encoding="utf-8", errors="surrogateescape")
    print(f"  written -> {path}")
    return 0


def unpatch_one(root: Path, target: Target, dry_run: bool) -> int:
    path = root / target.rel
    backup = Path(str(path) + target.backup_suffix)
    if not backup.is_file():
        print(f"skip: no backup {backup}")
        return 0
    if dry_run:
        print(f"would restore {path} from {backup}")
        return 0
    shutil.copyfile(backup, path)
    print(f"restored {path}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--efinity-root", default=DEFAULT_EFINITY_HOME,
                    help=f"Efinity install root (default: $EFINITY_HOME or {DEFAULT_EFINITY_HOME!r})")
    ap.add_argument("--dry-run", action="store_true",
                    help="show what would change without writing")
    ap.add_argument("--unpatch", action="store_true",
                    help=f"restore from {BACKUP_SUFFIX} backups next to each target")
    args = ap.parse_args()

    root = Path(args.efinity_root)
    if not root.is_dir():
        print(f"error: --efinity-root {root} not found", file=sys.stderr)
        return 2

    rc = 0
    for target in TARGETS:
        print(f"\n{root / target.rel}:")
        if args.unpatch:
            r = unpatch_one(root, target, args.dry_run)
        else:
            r = process_one(root, target, args.dry_run)
        if r > 0:
            rc = 1
    return rc


if __name__ == "__main__":
    sys.exit(main())
