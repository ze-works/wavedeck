"""Pure-data helpers — BitSequence conversion, link-error heuristics,
LogicN trigger op-code tables.  No I/O, no global state.
"""
from __future__ import annotations
import os
from typing import Optional

from pyftdi.bits import BitSequence


# ---------------------------------------------------------------------------
# Hardware-link error detection
# ---------------------------------------------------------------------------
_LINK_ERR_NAMES = {
    "USBError", "FtdiError", "UsbToolsError", "DeviceNotFoundError",
    "JtagError", "JCFError",
}
_LINK_ERR_HINTS = (
    "no such device", "entity not found", "device", "ftdi",
    "endpoint", "io error", "pipe", "disconnected", "not found",
    "operation timed out", "timeout",
)


def is_link_error(exc: BaseException) -> bool:
    """Heuristic: did the JTAG/USB transport go away?"""
    if isinstance(exc, (TimeoutError, ConnectionError)):
        return True
    if type(exc).__name__ in _LINK_ERR_NAMES:
        return True
    msg = str(exc).lower()
    return any(h in msg for h in _LINK_ERR_HINTS)


# ---------------------------------------------------------------------------
# RTL pattern_in codes (la_compare_unit.v)
# ---------------------------------------------------------------------------
# 1-bit probes use one set of codes, multi-bit probes use another.
TRIG_OP_1BIT = {
    "nop": 0, "zero": 1, "one": 2, "dontcare": 3,
    "rise": 4, "fall": 5, "both_edge": 6, "no_tran": 7,
}
TRIG_OP_NBIT = {
    "nop": 0, "eq": 1, "neq": 2, "lt": 3, "le": 4, "gt": 5, "ge": 6,
}
GLOBAL_OPS = {"AND", "OR", "NAND", "NOR"}


# ---------------------------------------------------------------------------
# Environment helpers
# ---------------------------------------------------------------------------
def efinity_home(default: str = r"C:\SW\Efinity\2025.2") -> str:
    """Return the Efinity install root.  Honours $EFINITY_HOME if set,
    otherwise falls back to the 2025.2 default.  Use this in scripts
    instead of hard-coding the install path so end-users can keep
    Efinity in a non-default location."""
    return os.environ.get("EFINITY_HOME") or default


# ---------------------------------------------------------------------------
# Bit helpers
# ---------------------------------------------------------------------------
def bs_from_int(value: int, width: int) -> BitSequence:
    bits = [(value >> i) & 1 for i in range(width)]
    return BitSequence(bits)


def bs_to_hex(bs: Optional[BitSequence]) -> Optional[str]:
    if bs is None:
        return None
    seq = list(bs.sequence())
    n = 0
    for i, bit in enumerate(seq):
        if bit:
            n |= 1 << i
    return f"0x{n:0{(len(seq) + 3) // 4}x}"


def bs_to_int(bs: Optional[BitSequence]) -> Optional[int]:
    if bs is None:
        return None
    n = 0
    for i, bit in enumerate(bs.sequence()):
        if bit:
            n |= 1 << i
    return n
