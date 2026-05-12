
# WaveDeck — Browser-based ILA / VIO + AXI for Efinix Titanium

A web-UI replacement for the Efinity Debugger GUI, plus a discovery-and-fix
log for several bugs in Efinity 2025.2's LogicN (Logic Analyzer) HDL and
its Python control stack. Works against any Efinix Titanium part that
already has a `debug_profile.json` set up via the standard `efx_dbg.rtl_gen`
flow.

---

## Why this exists

Efinity ships a **debug-core inserter** that wires up an on-chip Logic
Analyzer and dumps captures to a VCD file.  Functional, but the
inner loop ("change something → rebuild → reload → capture →
open VCD → inspect → repeat") is painfully slow for the kind of
interactive debugging Xilinx ChipScope / Vivado ILA / Intel Signal Tap
users are used to.  We wanted **that kind of tool** for Titanium.

This repo is what happened when we built one ourselves.

A few caveats up front:

- **The JTAG protocol bits are self-reverse-engineered.**  Efinity's
  internal JTAG framing (`debug_hub` register layout,
  `set_window_regs` semantics, etc.) is not publicly documented, so
  the implementation in this repo was derived by reading the bundled
  Python sources (`debugger/bin/efx_dbg/*.py`) and observing real
  captures.  It works on our hardware against Efinity 2025.2, but it
  is **not** an official reference.
- **We modify the LogicN debug-core source as well.**  Two RTL
  templates in the Efinity install have bugs that bite when you
  actually use the LA (see `efinity_bug.md` §2.2 / §3); we patch them
  via `patch/patch_efinity.py`.  These are the smallest changes we
  found that produced correct behaviour on our captures.
- **Bug reports and cleaner workarounds are welcome** — please file
  an issue or a PR.

## What this is

- **WebUI** (`wavedeck/` Python package) — wraps `efx_dbg.jtag.JtagManager`
  and serves a Canvas-based wave viewer over `http://127.0.0.1:8080`. No
  Efinity GUI required.
- **Live AXI4-Lite / AXI4-Full / AXI4-Stream decoders** — capture raw
  bus signals with the on-chip LA, decode them in the browser, and see
  per-transaction labels (`WR 0x04 = 0xB1B1B1B1`, `RD burst @0x100 len=4
  → [0xC0DE0000, …]`, etc.) drawn directly on the wave panel.
- **Auto-connect** — one click picks the FTDI device, port, TAP family
  and JTAG USER channel from the profile.
- **Profile / bitstream mismatch detection** — connect refuses to come up
  if the on-chip core UUIDs don't match the profile, instead of failing
  silently many JTAG transactions later.
- **Bit-level fix log** — `efinity_bug.md` walks through every
  Efinity 2025.2 vendor bug we hit, what we changed and why.
  `patch/patch_efinity.py` patches the Efinity install **once**
  so every freshly generated `debug_top.v` is correct out of the box;
  `patch/patch_debug_top.py` is the alternative if you don't want to
  touch the Efinity tree (re-applied per project after `gen_debug.bat`).

The host machine is Windows (because Efinity is Windows-only) and
everything is scripted from `cmd.exe`.

## Demos

### ⚡ Auto-connect + capture
![auto-connect demo](docs/connect.gif)

### 🔍 Bus decoders (AXI-Lite / AXI-Full / AXI-Stream)
![bus decoder demo](docs/bus.gif)

### Right-click menu, drag-reorder, collapsible bus groups
![ui demo](docs/ui.gif)

## Layout

```
.
├── README.md  USAGE.md  LICENSE
├── efinity_bug.md         – vendor-bug analysis + workarounds
├── wavedeck/              ★ THE PRODUCT: browser-based ILA/VIO UI
│   ├── __init__.py / __main__.py / bits.py / profile.py / state.py / http_api.py
│   ├── run_server.bat
│   └── static/{index.html, style.css, app.js}
├── patch/                 ★ THE PRODUCT: idempotent patch scripts
│   ├── patch_efinity.py       – ONE-SHOT patch of the Efinity install
│   │                            (hiftdi/jtag.py + LogicN RTL templates) →
│   │                            every freshly-generated debug_top.v is
│   │                            already correct
│   └── patch_debug_top.py     – fallback: patch each per-project debug_top.v
│                                after rtl_gen, if you'd rather not touch
│                                the Efinity tree
├── demo/                  – example FPGA projects that USE wavedeck + patch
│   ├── ti375_ila/             – main demo: VIO + LA on Ti375C529 Dev Kit
│   │   ├── counter_top.{v,xml,sdc,peri.xml}
│   │   ├── debug_profile.json
│   │   ├── gen_debug.bat        – calls `python -m efx_dbg.rtl_gen`
│   │   ├── _build_bit.bat       – wraps efx_run.bat --flow compile
│   │   └── _pgm_jtag.bat        – wraps ftdi_pgm.bat with hiftdi:// URL
│   ├── ti375_ila_la/          – LA-only variant (UI gating demo)
│   ├── ti375_ila_vio/         – VIO-only variant
│   └── ti375_bus/             – AXI4-Lite/Full/Stream traffic + decoder demo
└── docs/
    └── {connect,bus,ui}.gif   – the GIFs embedded above
```

### What the `_*.bat` files do

These are thin convenience wrappers — you can also invoke Efinity
directly if you prefer.

| Script | Underlying Efinity command (one-liner) |
|---|---|
| `gen_debug.bat`   | `python -m efx_dbg.rtl_gen -f debug_profile.json` |
| `_build_bit.bat`  | `efx_run.bat counter_top.xml --flow compile` |
| `_pgm_jtag.bat`   | `ftdi_pgm.bat -m jtag -u hiftdi://0x0403:0x6011/1 -b "Generic Board Profile Using FT4232" outflow\counter_top.bit` |

### Patching Efinity once

Before the first connect, run **`python patch\patch_efinity.py`** —
a single, idempotent command that applies both vendor patches in
one go:

| File patched | Why | efinity_bug.md ref |
|---|---|---|
| `pgm\bin\efx_pgm\hiftdi\jtag.py` | Adds `init=None` so FTDIBUS-bound dev-kits can connect | §1 |
| `debugger\rtl\LogicN\fifo_with_read.v` | Make `din_p3 = din` combinational → captured sample is the cycle that fired, not the cycle before | §2.2 |

Auto-creates `*.bak.efinity_patch` backups; restore with
`python patch\patch_efinity.py --unpatch`.  Re-running is a no-op.

After this you can ignore `patch_debug_top.py` entirely — every
freshly generated `debug_top.v` will already include the fixes.

> Don't want to modify the Efinity install?  Skip `patch_efinity.py`
> and edit each `gen_debug.bat` to call
> `python ..\..\patch\patch_debug_top.py debug_top.v` right after
> `rtl_gen` instead.  Per-project, fragile against `rtl_gen` re-runs
> (the patch must be re-applied every time), but leaves your Efinity
> install untouched.

## Requirements

- **Efinity 2025.2** (only Titanium has been tested; Trion should
  work via the `efx` TAP).  Default install location:
  `C:\SW\Efinity\2025.2\`.  If you install Efinity elsewhere, set the
  environment variable `EFINITY_HOME` to that path — every `.bat`
  script and `patch_efinity.py` honour it.
- **Ti375C529 Development Kit** (any board with FT4232H/USB-JTAG works,
  but the `_pgm_*.bat` programmer wrappers default to the Titanium
  dev-kit URL).

## Quick start

```cmd
:: 1. clone the repo under C:\ (UNC paths break Efinity's tools)
cd C:\temp
git clone https://github.com/<you>/<repo> wavedeck
cd wavedeck

:: 2. patch the Efinity install once (one-shot, idempotent)
python patch\patch_efinity.py

:: 3. build + program the main demo
cd demo\ti375_ila
gen_debug.bat
_build_bit.bat
_pgm_jtag.bat

:: 4. start WaveDeck (browser UI on port 8080)
cd ..\..
wavedeck\run_server.bat
```

Then open `http://127.0.0.1:8080/`, click **⚡ Auto-connect**, and press
**▶▶ Run-imm**.

> The `.bat` files hard-code `C:\temp\wavedeck\…` paths.  If you clone
> elsewhere, edit them to match.

### Try the other demos

```cmd
:: AXI bus-decoder demo
cd C:\temp\wavedeck\demo\ti375_bus
gen_debug.bat
_build_bit.bat
_pgm_jtag.bat
:: in the WebUI, pick demo/ti375_bus/debug_profile.json from the
:: profile dropdown and press ▶▶ Run-imm.
```

`demo/ti375_ila_la/` (LA-only) and `demo/ti375_ila_vio/` (VIO-only)
follow the same pattern.

## Usage walk-through

See **[USAGE.md](USAGE.md)** for full step-by-step usage of all panels,
including Setup drawer (window/trigger/capture), bus-decoder drawer,
wave-panel zoom/pan, signal show/hide/reorder, dividers, and the
right-click context menus.

## License

[MIT](LICENSE) — keep the copyright notice, do anything you want with
the code, no warranty.

