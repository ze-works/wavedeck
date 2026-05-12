#!/usr/bin/env python3
"""Re-apply our Efinity 2025.2 LogicN workaround to a generated
`debug_top.v`.

This is the **per-project fallback** for users who don't want to touch
the Efinity install tree.  If you ran `patch_efinity.py` once on your
Efinity install, every freshly generated `debug_top.v` already includes
the fix below — you don't need this script.

One patch:

  fifo_with_read PIPE=0 branch: drive `din_p2`/`din_p3` from `din`
  combinationally instead of registering through one stage.  Fixes
  the documented 1-cycle data-vs-push offset that otherwise causes
  BASIC-capture-mode samples to be one cycle stale (efinity_bug.md
  §2.2).

Idempotent: re-running on an already-patched file is a no-op.
Silently exits if the file has no LA core (e.g. VIO-only project),
because then the FIFO pattern isn't present.

Usage:
    python patch_debug_top.py path/to/debug_top.v

Exits non-zero only if the file genuinely looks malformed (the FIFO
block matches neither the vendor original nor our patched form).
"""
from __future__ import annotations
import argparse, sys
from pathlib import Path


# --- fifo_with_read PIPE=0 branch ------------------------------------------
FIFO_VENDOR = """        end else begin
            always @(posedge clk) begin
                din_p2 <= din;
            end
            always @(*) begin
                din_p3 = din_p2;
                push_p2 = push;
                pop_p2 = pop;
            end
        end
    endgenerate"""

FIFO_PATCHED = """        end else begin
            // EFINITY 2025.2 BUG WORKAROUND (efinity_bug.md §2.2):
            // align data and push paths combinationally so capture_enable[T]
            // writes din[T] (not din[T-1]).
            always @(*) begin
                din_p2 = din;
                din_p3 = din;
                push_p2 = push;
                pop_p2 = pop;
            end
        end
    endgenerate"""


def apply_one(text: str, vendor: str, patched: str) -> tuple[str, str]:
    """Return (new_text, 'patched' | 'already' | 'absent')."""
    if vendor in text:
        return text.replace(vendor, patched, 1), "patched"
    if patched in text:
        return text, "already"
    return text, "absent"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("path", help="path to debug_top.v")
    ap.add_argument("-q", "--quiet", action="store_true",
                    help="suppress informational output")
    args = ap.parse_args()

    p = Path(args.path)
    if not p.is_file():
        print(f"error: {p} not found", file=sys.stderr)
        return 2

    text = p.read_text(encoding="utf-8", errors="surrogateescape")
    new_text, status = apply_one(text, FIFO_VENDOR, FIFO_PATCHED)

    if status == "absent":
        if not args.quiet:
            print(f"patch_debug_top: {p.name} has no fifo_with_read pattern "
                  "(VIO-only design, or Efinity changed the template).  Nothing to do.")
        return 0

    if status == "patched":
        p.write_text(new_text, encoding="utf-8", errors="surrogateescape")

    if not args.quiet:
        print(f"patch_debug_top: fifo_with_read    {status}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
