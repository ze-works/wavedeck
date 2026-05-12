# Efinity 2025.2 vendor file modifications

This file lists every change we have made to files **inside the Efinity
install tree** (`C:\SW\Efinity\2025.2\…`) so that they can be re-applied
after an Efinity reinstall / upgrade and so the "this isn't pristine
vendor code" provenance is documented.

The auto-generated `debug_top.v` for our project lives outside the
Efinity tree (e.g. `C:\temp\wavedeck\ti375_ila\debug_top.v`), but it is
re-generated from the Efinity-installed templates whenever
`gen_debug.bat` (`python -m efx_dbg.rtl_gen`) runs, so any edits we
make to it must be re-applied after each regeneration.  Those are
listed in §3.

---

## 1. `pgm\bin\efx_pgm\hiftdi\jtag.py`  (2026-05-10)

Backup: `pgm\bin\efx_pgm\hiftdi\jtag.py.bak.before_init_param`

`efx_dbg/jcf.py:846` calls `_engine_provider.configure(url, init)` with
two positional arguments, but the hiftdi backend's `JtagController`
and `JtagEngine` both define `configure(self, url)` — single-arg.
Result: `TypeError: JtagEngine.configure() takes 2 positional arguments
but 3 were given` for any FTDIBUS-bound device on Windows
(`EFX_HIFTDI_ENABLE=1`).

**Patch (added `init=None` to two methods):**

```diff
 class JtagController:
-    def configure(self, url: str) -> None:
+    def configure(self, url: str, init=None) -> None:
         """Configure the FTDI interface as a JTAG controller"""
         self._ftdi.open_mpsse_from_url(
             url, direction=self.direction, frequency=self._frequency)

 class JtagEngine:
-    def configure(self, url: str) -> None:
+    def configure(self, url: str, init=None) -> None:
         """Configure the FTDI interface as a JTAG controller"""
-        self._ctrl.configure(url)
+        self._ctrl.configure(url, init)
```

`init` is openocd-only state, ignored by the FTDI path — accepting and
discarding it is safe.

---

## 2. Issues we filed bug-tickets for in our own code rather than
patching Efinity (no vendor edit needed)

These are real Efinity 2025.2 bugs we worked around at the
`server.py` layer or in the project files; documenting here so the next
person reading this repo understands which knobs not to trust.

### 2.1 `LogicNController.set_window_regs()` is a no-op

`debugger\bin\efx_dbg\jtag.py:1162` builds a 40-bit `BitSequence` for
INTREG_WINDOW_PROP=R3 but the actual `jtag_engine.write_dr_with_ir(bseq)`
call is **commented out** — only a `print('write_dr: %s', reg_seq)`
remains.  Plus the construction uses 17 bits for `num_window` and
5 bits for `window_depth_log` directly without the rest of the
82-bit DR framing (regid/CMD/top-select).

Effect: `set_la_window_regs(...)` succeeds at the controller-side dict
level (`set_property('window_depth', N)`) but never actually writes the
HW register, so the LA stays at its reset default
(`la_window_depth = clog2(DATA_DEPTH)`, `la_num_trigger = 1`).
Symptoms: depth-32 captures behave like depth-1024 captures, BASIC
capture mode misbehaves because the BIU state machine doesn't know
the real window size.

Workaround in `server.py` (`set_la_window`): call `_reg_write_seq(3, ...)`
ourselves with the correct 64-bit regval payload
(`window_depth_log<<59 | num_window<<42`) and `write_dr_with_ir`.

### 2.2 LogicN BASIC-capture FIFO has a 1-cycle data-vs-push offset

`rtl\LogicN\fifo_with_read.v` registers `din_p2 <= din;` even with
`PIPE=0`, but leaves `push_p2 = push;` combinational.  Result: when
`capture_enable[T]=1` triggers a write, the BRAM stores `din[T-1]`,
not `din[T]`.  For a 1-cycle pulse signal (e.g. `tick`), the captured
sample is the cycle **before** the pulse; the pulse itself is never
in the buffer when used as a BASIC capture filter.

PIPE=1 doesn't help — it doubles the data delay to 2 stages while
the push gets 1 stage, leaving the same 1-cycle offset.

**Fix in the generated `debug_top.v` (§3 below):** make the PIPE=0
branch of `fifo_with_read` combinational on the data path as well —
`din_p3 = din;` instead of `din_p3 = din_p2;`.  Both data and push
then have zero pipeline stages and arrive at the RAM aligned.

Verified 2026-05-11 with `depth=32, capture cond tick==1, run-imm`:
all 32 samples have tick=1 (previously sample 1 was 0).

### 2.3 LogicN `_reg_write_seq` produces a 42-bit DR for R0 writes

`debugger\bin\efx_dbg\jtag.py:931` does `bseq.append(regval)` (no
length-cast) for `regid==0` while padding to `REG_WIDTH=64` for every
other regid.  R0 carries the run/stop/trig_pos/tu_pttrn/cu_pttrn
control bits and is normally 24 bits of payload, so a write shifts
24 + 13 (regid) + 4 (CMD) + 1 (top-select) = 42 bits into a DR that
is actually 82 bits wide.  The remaining 40 high bits of the DR keep
their previous values from whatever shift happened last.

In practice, the high bits land outside any field the LogicN RTL
actually cares about for R0 writes, so this hasn't caused a visible
bug — but it makes the trace logs misleading.  We left this alone.

---

## 3. The actual RTL fix — only one line is wrong

`patch_efinity.py` applies a single change to
`debugger\rtl\LogicN\fifo_with_read.v`:

```diff
     // PIPE=0 branch (around line 232): make the data path
     // combinational so it matches the always-combinational push path.
-        end else begin
-            always @(posedge clk) begin
-                din_p2 <= din;
-            end
-            always @(*) begin
-                din_p3 = din_p2;
-                push_p2 = push;
-                pop_p2 = pop;
-            end
-        end
+        end else begin
+            always @(*) begin
+                din_p2 = din;
+                din_p3 = din;
+                push_p2 = push;
+                pop_p2 = pop;
+            end
+        end
```

The wider tick pulse in `counter_top.v` is no longer required for
correctness — kept anyway because it makes the demo capture fill its
buffer within a single 16M-cycle counter wrap, which is faster to
demonstrate visually.
