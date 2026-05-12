"""IlaState — wraps an active JtagManager session and provides every
operation the HTTP layer exposes.

The class is intentionally one file (~600 lines) instead of split
across vio.py / la.py / axi.py / i2c.py: every method shares the same
self.lock + self.dbg_session, and breaking them apart would create a
spaghetti of cross-imports for marginal gain.  Method order roughly
follows: connection → introspection → VIO → LA → LA-settings → AXI →
I2C.
"""
from __future__ import annotations

import io
import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Optional

from efx_dbg.jtag import JtagManager
from efx_dbg.define import DebugProfileBuilder

from .bits import (
    bs_from_int, bs_to_hex, bs_to_int,
    is_link_error, TRIG_OP_1BIT, TRIG_OP_NBIT, GLOBAL_OPS,
)

LOG = logging.getLogger("wavedeck")


class IlaState:

    def __init__(self, profile_path: Path):
        self.profile_path = profile_path
        self.profile, _warn = DebugProfileBuilder.from_file(str(profile_path))
        self.mgr = JtagManager()
        self.jtag_session = None
        self.dbg_session = None
        self.lock = threading.Lock()
        # Held while a /api/profile/browse PowerShell dialog is open so
        # double-clicks on the Browse button don't spawn N dialogs.
        self.browse_lock = threading.Lock()
        self.last_error: Optional[str] = None
        self.last_settings: dict = {}    # core -> {"trigger":{...}, "capture":{...}, "window":{...}}

    # ---- introspection ---------------------------------------------------
    def _profile_json(self) -> dict:
        """Re-read the profile JSON from disk (cheap; <few KB).  Used to
        pluck out the `decoders:` block and other sections the
        DebugProfileBuilder doesn't expose directly."""
        try:
            with open(self.profile_path) as f:
                return json.load(f)
        except Exception:
            return {}

    def decoders(self) -> list:
        """Return the profile's decoders[] section (may be empty)."""
        return self._profile_json().get("decoders", []) or []

    def save_decoders(self, decoders: list) -> dict:
        """Persist a decoders[] list back into the profile JSON.
        Returns {"ok":True, "path":...} on success."""
        pj = self._profile_json()
        pj["decoders"] = decoders
        with open(self.profile_path, "w") as f:
            json.dump(pj, f, indent=2)
        return {"ok": True, "path": str(self.profile_path)}

    def cores(self):
        out = []
        for core in self.profile.list_cores():
            entry = {"name": core.get_name(), "type": core.get_type(), "uuid": core.get_uuid()}
            t = core.get_type()
            if t == "vio":
                entry["probes"] = [
                    {"name": n, "width": w, "init": i,
                     "direction": "out" if i is not None else "in"}
                    for (n, w, i) in core.get_probes()
                ]
            elif t == "la":
                entry["probes"] = [
                    {"name": n, "width": w, "probe_type": pt, "idx": i}
                    for (n, w, pt, i) in core.get_probes()
                ]
                entry["data_depth"] = core.data_depth
                # capture_control: whether the bitstream actually
                # instantiates the per-probe capture-condition logic.
                # See edb_la_top.v ~line 3881 — when this is False the
                # capture_enable signal is hard-wired to 1 and any
                # capture-condition we POST is silently ignored.
                entry["capture_control"] = bool(getattr(core, "capture_control", False))
                entry["trigin_en"]       = bool(getattr(core, "trigin_en", False))
                entry["trigout_en"]      = bool(getattr(core, "trigout_en", False))
            # axi / i2c_apb don't have user-visible probes — controllers
            # expose register R/W directly.
            out.append(entry)
        return out

    def list_devices(self):
        return [
            {"vid": v, "pid": p, "sernum": s, "iface": i, "desc": d}
            for v, p, s, i, d in JtagManager.list_usb_devices()
        ]

    # ---- connection ------------------------------------------------------
    def connect(self, sernum: str = "", port: int = 1, tap: str = "efx_ti",
                user: str = "USER1", freq: float = 3e6,
                url: Optional[str] = None):
        with self.lock:
            if self.dbg_session is not None:
                return {"already_connected": True}
            # On Windows with FTDIBUS-bound FTDI chips (the default driver for
            # Efinix dev boards) pyftdi cannot grab the device, so route through
            # the libftd2xx backend by constructing a hiftdi:// URL when the env
            # flag is set.
            if not url and os.environ.get("EFX_HIFTDI_ENABLE") == "1":
                devs = JtagManager.list_usb_devices()
                match = next((d for d in devs if (d[2] or "") == (sernum or "")), None)
                if match:
                    vid, pid = match[0], match[1]
                    url = f"hiftdi://0x{vid:04x}:0x{pid:04x}/{port}"
            kwargs = {"tap": tap, "user": user, "freq": freq}
            if url:
                kwargs["url"] = url
            else:
                kwargs["sernum"] = sernum
                kwargs["port"] = port
            self.jtag_session = self.mgr.config_jtag(**kwargs)
            self.dbg_session = self.mgr.config_debug(self.jtag_session, self.profile)
            self.dbg_session.build_controllers()
            # Profile ⇄ bitstream mismatch detection: validate_debug_cores
            # reads each core's UUID from HW and compares to the profile.
            # Roll the connection back on mismatch so the UI returns an
            # actionable error instead of letting the user issue further
            # commands against a wrong bitstream.
            try:
                self.mgr.validate_debug_cores(self.dbg_session)
            except Exception as e:
                detail = str(e)
                try:
                    self.mgr.unconfig_debug(self.dbg_session)
                    self.mgr.unconfig_jtag(self.jtag_session)
                except Exception:
                    pass
                self.dbg_session = None; self.jtag_session = None
                self.last_error = f"profile/bitstream mismatch: {detail}"
                raise RuntimeError(self.last_error) from None
            cores = []
            for cname, ctrl in self.dbg_session.get_controllers():
                uuid_hex = ctrl.read_uuid() if hasattr(ctrl, "read_uuid") else ""
                cores.append({"name": cname, "uuid": uuid_hex})
            return {"connected": True, "session_id": self.jtag_session.session_id,
                    "url": kwargs.get("url") or f"ftdi sernum={sernum} port={port}",
                    "cores": cores}

    def connect_auto(self):
        """One-click auto-connect.

        - Picks the FTDI device automatically if exactly one is plugged in.
        - port defaults to 1 (Efinix dev kit JTAG channel = BDBUS).
        - jtag_user is taken from profile.session.wizard.jtag_user.
        - tap tries 'efx_ti' first (Titanium) then 'efx' (Trion) — the
          first one that lets validate_debug_cores succeed wins.
        """
        with self.lock:
            if self.dbg_session is not None:
                return {"already_connected": True}
        devs = JtagManager.list_usb_devices()
        if len(devs) == 0:
            raise RuntimeError("auto-connect: no FTDI device detected")
        if len(devs) > 1:
            raise RuntimeError(
                f"auto-connect: {len(devs)} FTDI devices found, pick one in the device dropdown")
        vid, pid, sernum, _iface, _desc = devs[0]
        # jtag_user from profile (fallback USER1) — read JSON directly
        # since DebugProfileBuilder does not expose the wizard section.
        user = "USER1"
        try:
            with open(self.profile_path) as f:
                pj = json.load(f)
            user = ((pj.get("session") or {}).get("wizard") or {}).get("jtag_user") or user
        except Exception:
            pass
        port = 1
        last_err: Optional[Exception] = None
        for tap in ("efx_ti", "efx"):
            try:
                url = (f"hiftdi://0x{vid:04x}:0x{pid:04x}/{port}"
                       if os.environ.get("EFX_HIFTDI_ENABLE") == "1" else None)
                return self.connect(sernum=sernum or "", port=port, tap=tap,
                                    user=user, url=url)
            except Exception as e:
                last_err = e
                # UUID mismatch means the TAP and JTAG link were fine — the
                # bitstream just doesn't match the profile.  Stop here:
                # trying the other TAP would only produce a different but
                # equally wrong garbage UUID and mask the real problem.
                if "mismatch" in str(e).lower():
                    raise RuntimeError(str(e)) from None
                continue
        raise RuntimeError(f"no JTAG TAP responded. last error: {last_err}")

    def disconnect(self):
        with self.lock:
            self._teardown_locked(reason=None)

    def _teardown_locked(self, reason: Optional[str]):
        """Called with self.lock already held. Idempotent, ignores teardown errors."""
        if self.dbg_session is not None:
            try: self.mgr.unconfig_debug(self.dbg_session)
            except Exception: pass
            self.dbg_session = None
        if self.jtag_session is not None:
            try: self.mgr.unconfig_jtag(self.jtag_session)
            except Exception: pass
            self.jtag_session = None
        if reason:
            self.last_error = reason
            LOG.warning("Auto-disconnect: %s", reason)

    def auto_disconnect(self, reason: str):
        """Forcibly drop the session — call when a JTAG transport error is detected."""
        with self.lock:
            if self.dbg_session is None and self.jtag_session is None:
                self.last_error = reason
                return
            self._teardown_locked(reason=reason)

    def heartbeat(self) -> dict:
        """Cheap JTAG round-trip; if it fails, auto-disconnect.

        Result: {connected, last_error?}.
        """
        if self.dbg_session is None:
            return {"connected": False, "last_error": self.last_error}
        # Prefer LA get_la_state (a single small DR read) over VIO burst read.
        cores = list(self.profile.list_cores())
        cores.sort(key=lambda c: 0 if c.get_type() == "la" else 1)
        try:
            for core in cores:
                t = core.get_type()
                if t == "la":
                    self.mgr.get_la_state(self.dbg_session, core.get_name())
                    return {"connected": True}
                if t == "vio":
                    self.mgr.read_vio(self.dbg_session, core.get_name())
                    return {"connected": True}
            return {"connected": True}    # no LA / VIO cores; nothing to ping
        except Exception as exc:
            if is_link_error(exc):
                self.auto_disconnect(f"{type(exc).__name__}: {exc}")
                return {"connected": False, "last_error": self.last_error}
            raise

    def status(self, ping: bool = False):
        if ping and self.dbg_session is not None:
            self.heartbeat()
        return {
            "connected": self.dbg_session is not None,
            "profile": str(self.profile_path),
            "last_error": self.last_error,
        }

    def _need(self):
        if self.dbg_session is None:
            raise RuntimeError("Not connected. Call /api/connect first.")

    # ---- VIO -------------------------------------------------------------
    def vio_read(self, core: str):
        self._need()
        spec = self.profile.get_core_spec(core)
        probes = spec.get_probes()
        probe_in = self.mgr.read_vio(self.dbg_session, core)
        probe_out = self.mgr.get_vio_property(self.dbg_session, core, "probe_out")
        in_iter = iter(probe_in); out_iter = iter(probe_out)
        rows = []
        for name, width, init in probes:
            if init is None:
                bs = next(in_iter, None)
                rows.append({"name": name, "width": width, "direction": "in",
                             "hex": bs_to_hex(bs), "value": bs_to_int(bs)})
            else:
                bs = next(out_iter, None)
                rows.append({"name": name, "width": width, "direction": "out",
                             "hex": bs_to_hex(bs), "value": bs_to_int(bs)})
        return rows

    def vio_write(self, core: str, values: list[dict]):
        self._need()
        probe_out = self.mgr.get_vio_property(self.dbg_session, core, "probe_out")
        new_out = list(probe_out)
        spec = self.profile.get_core_spec(core)
        probes = spec.get_probes()
        probe_to_out = {}
        out_i = 0
        for i, (_, _, init) in enumerate(probes):
            if init is not None:
                probe_to_out[i] = out_i
                out_i += 1
        for v in values:
            i = int(v["idx"])
            val = int(v["hex"], 0) if isinstance(v["hex"], str) else int(v["hex"])
            o = probe_to_out.get(i)
            if o is None:
                continue
            new_out[o] = bs_from_int(val, probes[i][1])
        self.mgr.set_vio_probe_out(self.dbg_session, core, new_out)
        self.mgr.write_vio(self.dbg_session, core)
        return {"ok": True}

    # ---- LA --------------------------------------------------------------
    def la_run(self, core: str, immediate: bool = False):
        self._need()
        self.mgr.set_la_run_trig(self.dbg_session, core, imdt=immediate)
        return {"ok": True}

    def la_stop(self, core: str):
        self._need()
        self.mgr.set_la_stop_trig(self.dbg_session, core)
        return {"ok": True}

    def la_state(self, core: str):
        self._need()
        return {"state": self.mgr.get_la_state(self.dbg_session, core),
                "samples": self.mgr.get_la_sample_cnt(self.dbg_session, core)}

    def _unpack_la(self, core: str, rows):
        spec = self.profile.get_core_spec(core)
        data_probes = [(n, w) for (n, w, _, _) in spec.get_probes(data_en=True, trig_en=False)]
        widths = [w for _, w in data_probes]
        names = [n for n, _ in data_probes]
        signals = {n: [] for n in names}
        # Diagnostic: log first/last 3 raw rows so we can sanity-check
        # bit layout when the higher-level interpretation looks wrong.
        if rows:
            for label, idx in (("row[0]", 0), ("row[1]", 1),
                               (f"row[{len(rows)-1}]", len(rows)-1)):
                if idx < len(rows):
                    bits = list(rows[idx].sequence())
                    nbits = len(bits)
                    raw = ''.join('1' if b else '0' for b in reversed(bits))
                    LOG.info("read_la %s len=%d (MSB-first): %s", label, nbits, raw)
        for row in rows:
            bits = list(row.sequence())
            offset = 0
            for w, n in zip(widths, names):
                seg = bits[offset:offset + w]
                offset += w
                v = 0
                for i, b in enumerate(seg):
                    if b:
                        v |= 1 << i
                signals[n].append(v)
        return {"depth": len(rows),
                "signals": [{"name": n, "width": w, "values": signals[n]} for n, w in zip(names, widths)]}

    def _la_meta(self, core: str) -> dict:
        """Return {trig_pos, window_depth, num_window} as currently configured."""
        try:
            return {
                "trig_pos":     self.mgr.get_la_property(self.dbg_session, core, "trig_pos"),
                "window_depth": self.mgr.get_la_property(self.dbg_session, core, "window_depth"),
                "num_window":   self.mgr.get_la_property(self.dbg_session, core, "num_window"),
            }
        except Exception:
            return {}

    def la_read(self, core: str):
        self._need()
        rows = self.mgr.read_la(self.dbg_session, core)
        out = self._unpack_la(core, rows)
        out.update(self._la_meta(core))
        return out

    def la_run_and_read(self, core: str, immediate: bool = False, timeout_s: float = 8.0):
        """Arm trigger, poll until the capture is done, then read it."""
        self._need()
        self.mgr.set_la_run_trig(self.dbg_session, core, imdt=immediate)
        deadline = time.time() + timeout_s
        last_state = ""
        while time.time() < deadline:
            st = self.mgr.get_la_state(self.dbg_session, core)
            last_state = st
            if st in ("FULL", "POST_TRIG_DONE", "DONE", "RUN_DONE"):
                break
            time.sleep(0.05)
        else:
            # timeout — stop and read whatever we have
            self.mgr.set_la_stop_trig(self.dbg_session, core)
        rows = self.mgr.read_la(self.dbg_session, core)
        out = self._unpack_la(core, rows)
        out["final_state"] = last_state
        out.update(self._la_meta(core))
        return out

    def la_vcd(self, core: str) -> str:
        self._need()
        rows = self.mgr.read_la(self.dbg_session, core)
        spec = self.profile.get_core_spec(core)
        buf = io.StringIO()
        self.mgr.la_export_vcd(self.dbg_session, core, buf, rows, spec.data_depth)
        return buf.getvalue()

    # ---- LA trigger / capture / window ----------------------------------
    @staticmethod
    def _parse_value_mask(value: str, radix: int, width: int):
        """Parse a value (possibly with 'X' don't-cares) into (cmpr, mask)."""
        if not value:
            return (0, 0)
        max_mask = (1 << width) - 1
        v = value.strip().upper()
        if "X" in v:
            if radix == 10:
                raise ValueError("decimal value cannot contain 'X'")
            ch_one = "1" if radix == 2 else "F"
            cmpr = int(v.replace("X", "0"), radix)
            mask = int("".join(ch_one if c != "X" else "0" for c in v), radix)
        else:
            cmpr = int(v, radix)
            mask = max_mask
        return (cmpr & max_mask, mask & max_mask)

    def _op_code(self, op: str, width: int) -> int:
        op = (op or "nop").lower()
        if width == 1:
            if op not in TRIG_OP_1BIT:
                raise ValueError(f"unknown 1-bit op {op!r}")
            return TRIG_OP_1BIT[op]
        if op not in TRIG_OP_NBIT:
            raise ValueError(f"unknown multi-bit op {op!r}")
        return TRIG_OP_NBIT[op]

    def set_la_trigger(self, core: str, probes: list[dict], global_op: str = "AND"):
        self._need()
        if global_op not in GLOBAL_OPS:
            raise ValueError(f"global_op must be one of {sorted(GLOBAL_OPS)}")
        spec = self.profile.get_core_spec(core)
        # spec.get_probes returns (name, width, probe_type, GLOBAL_idx); use
        # the global idx directly — it is the probe_id expected by
        # set_la_probe_regs and is what get_trigger_idx() takes.
        trig_eligible = spec.get_probes(trig_en=True)
        name_to_global = {}
        widths = {}
        for (n, w, _pt, gidx) in trig_eligible:
            name_to_global[n] = gidx
            widths[n] = w
        n_trig = len(trig_eligible)
        probes_en = [False] * n_trig
        applied = []
        for p in probes:
            name = p["name"]
            if name not in name_to_global:
                continue    # silently drop unknown probes
            gpid = name_to_global[name]
            w = widths[name]
            radix = int(p.get("radix", 16))
            value = str(p.get("value", "0"))
            op = str(p.get("op", "eq"))
            try:
                cmpr, mask = self._parse_value_mask(value, radix, w)
                op_code = self._op_code(op, w)
            except Exception as e:
                raise ValueError(f"probe {name!r}: {e}")
            self.mgr.set_la_probe_regs(self.dbg_session, core, gpid, {
                "trig_pttrn": op_code, "trig_cmpr": cmpr, "trig_mask": mask,
            })
            tid = spec.get_trigger_idx(gpid)
            if 0 <= tid < n_trig:
                probes_en[tid] = bool(p.get("enable", True))
            applied.append({"name": name, "pid": gpid, "tid": tid,
                            "op": op, "value": value,
                            "cmpr": cmpr, "mask": mask, "op_code": op_code,
                            "enable": probes_en[tid] if 0 <= tid < n_trig else True})
        self.mgr.la_select_probes(self.dbg_session, core, probes_en)
        self.mgr.set_la_property(self.dbg_session, core, "tu_pttrn", global_op)
        self.last_settings.setdefault(core, {})["trigger"] = {
            "global_op": global_op, "probes": applied}
        return {"ok": True, "global_op": global_op, "probes": applied,
                "probes_en": probes_en}

    def set_la_capture(self, core: str, probes: list[dict], global_op: str = "AND",
                       mode: str = "BASIC"):
        self._need()
        if global_op not in GLOBAL_OPS:
            raise ValueError(f"global_op must be one of {sorted(GLOBAL_OPS)}")
        if mode not in ("ALWAYS", "BASIC"):
            raise ValueError("mode must be 'ALWAYS' or 'BASIC'")
        spec = self.profile.get_core_spec(core)
        data_probes = spec.get_probes(data_en=True, trig_en=False)
        name_to_global = {}
        widths = {}
        for (n, w, _pt, gidx) in data_probes:
            name_to_global[n] = gidx
            widths[n] = w
        n_cap = len(data_probes)
        probes_en = [False] * n_cap
        applied = []
        if mode == "BASIC":
            for p in probes:
                name = p["name"]
                if name not in name_to_global:
                    continue
                gpid = name_to_global[name]
                w = widths[name]
                radix = int(p.get("radix", 16))
                value = str(p.get("value", "0"))
                op = str(p.get("op", "eq"))
                try:
                    cmpr, mask = self._parse_value_mask(value, radix, w)
                    op_code = self._op_code(op, w)
                except Exception as e:
                    raise ValueError(f"probe {name!r}: {e}")
                self.mgr.set_la_probe_capture_regs(self.dbg_session, core, gpid, {
                    "cap_pttn": op_code, "cap_cmpr": cmpr, "cap_mask": mask,
                })
                cid = spec.get_capture_idx(gpid)
                if 0 <= cid < n_cap:
                    probes_en[cid] = bool(p.get("enable", True))
                applied.append({"name": name, "pid": gpid, "cid": cid,
                                "op": op, "value": value,
                                "cmpr": cmpr, "mask": mask, "op_code": op_code,
                                "enable": probes_en[cid] if 0 <= cid < n_cap else True})
        self.mgr.la_capture_cond_probes(self.dbg_session, core, probes_en)
        self.mgr.set_la_property(self.dbg_session, core, "cu_pttrn", global_op)
        self.last_settings.setdefault(core, {})["capture"] = {
            "global_op": global_op, "mode": mode, "probes": applied}
        return {"ok": True, "global_op": global_op, "mode": mode,
                "probes": applied, "probes_en": probes_en}

    def set_la_window(self, core: str, *, trig_pos: Optional[int] = None,
                      window_depth: Optional[int] = None,
                      num_window: Optional[int] = None,
                      skip_count: Optional[int] = None):
        self._need()
        spec = self.profile.get_core_spec(core)
        depth = window_depth if window_depth is not None else spec.data_depth
        nw = num_window if num_window is not None else 1
        if depth < 1 or (depth & (depth - 1)) != 0:
            raise ValueError("window_depth must be a power of 2")
        if depth > spec.data_depth:
            raise ValueError(f"window_depth must be <= core data_depth ({spec.data_depth})")
        if depth * nw > spec.data_depth:
            raise ValueError(f"window_depth * num_window must be <= {spec.data_depth}")
        if trig_pos is not None:
            self.mgr.set_la_property(self.dbg_session, core, "trig_pos", int(trig_pos))
        self.mgr.set_la_property(self.dbg_session, core, "window_depth", int(depth))
        self.mgr.set_la_property(self.dbg_session, core, "num_window", int(nw))
        # Efinity 2025.2's set_la_window_regs is broken in two ways:
        #   1. The body builds a 40-bit BitSequence that doesn't match the
        #      82-bit DR layout the LA expects (regval is truncated to 22
        #      bits instead of REG_WIDTH=64).
        #   2. The actual write_dr_with_ir() call is commented out, so the
        #      function just print()s and never touches the TAP.
        # Without writing INTREG_WINDOW_PROP=R3 the FPGA keeps its reset
        # default (la_window_depth = clog2(DATA_DEPTH), la_num_trigger=1)
        # — which silently breaks any non-default window setting and BASIC
        # capture mode, since both depend on the LA state machine knowing
        # the real window size.  We program R3 ourselves via the standard
        # _reg_write_seq path.
        try:
            from efx_dbg.jtag import LogicNController
            obj = self.mgr._get_debugger_obj(self.dbg_session, core, LogicNController)
            depth_log = int.bit_length(int(depth)) - 1   # log2(depth) since depth is a power of two
            # R3 layout (64-bit regval, RTL reads MSB-first):
            #   [63:59] = window_depth_log (5 bits)
            #   [58:42] = num_trigger      (17 bits)
            #   [41:0]  = unused
            regval = (depth_log & 0x1F) << 59 | (int(nw) & 0x1FFFF) << 42
            INTREG_WINDOW_PROP = 3
            bseq = obj._reg_write_seq(INTREG_WINDOW_PROP, regval)
            with obj._engine.get_jtag_engine(obj.name) as jtag_engine:
                jtag_engine.write_dr_with_ir(bseq)
        except Exception as e:
            LOG.warning("INTREG_WINDOW_PROP write failed: %s", e)
        if skip_count is not None:
            sc = int(skip_count)
            if sc < 1:
                # la_trigger_skipper.v fires when trigger_count == skip_count-1.
                # skip_count=0 wraps to 2**64-1, which never fires in practice.
                LOG.warning("skip_count=%d coerced to 1 (RTL requires ≥ 1).", sc)
                sc = 1
            try:
                from efx_dbg.jtag import LogicNController
                obj = self.mgr._get_debugger_obj(self.dbg_session, core, LogicNController)
                obj.set_trigger_skip_count(sc)
            except Exception as e:
                LOG.warning("set_trigger_skip_count failed: %s", e)
        result = {"ok": True, "trig_pos": trig_pos, "window_depth": depth,
                  "num_window": nw, "skip_count": skip_count}
        self.last_settings.setdefault(core, {})["window"] = result
        return result

    def get_la_settings(self, core: str):
        return self.last_settings.get(core, {})

    # ---- AXI -------------------------------------------------------------
    def axi_read(self, core: str, addr: int, word_width: int, word_count: int):
        self._need()
        data = self.mgr.axi_read(self.dbg_session, core, word_width, addr, word_count)
        return {
            "addr": f"0x{addr:08x}",
            "word_width": word_width,
            "count": word_count,
            "data": [f"0x{int(d):0{word_width*2}x}" for d in data],
        }

    def axi_write(self, core: str, addr: int, word_width: int, data: list[int]):
        self._need()
        self.mgr.axi_write(self.dbg_session, core, word_width, addr, data)
        return {"ok": True, "addr": f"0x{addr:08x}", "wrote": len(data)}

    # ---- I2C-APB ---------------------------------------------------------
    def i2c_read32(self, core: str, slave_addr: int, addr: int, timeout: int = 1000):
        self._need()
        v = self.mgr.i2c_abp_read_32(self.dbg_session, core, slave_addr, addr, timeout=timeout)
        return {"addr": f"0x{addr:04x}", "data": f"0x{int(v):08x}", "slave": f"0x{slave_addr:02x}"}

    def i2c_write32(self, core: str, slave_addr: int, addr: int, data: int, timeout: int = 1000):
        self._need()
        self.mgr.i2c_abp_write_32(self.dbg_session, core, slave_addr, addr, data, timeout=timeout)
        return {"ok": True, "addr": f"0x{addr:04x}", "data": f"0x{int(data):08x}"}

    def i2c_info(self, core: str):
        self._need()
        return {
            "fpga_id":      f"0x{self.mgr.i2c_apb_get_fpga_id(self.dbg_session, core):04x}",
            "fpga_version": f"0x{self.mgr.i2c_apb_get_fpga_version(self.dbg_session, core):04x}",
        }


