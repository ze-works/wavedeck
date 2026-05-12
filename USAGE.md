# Usage walk-through

Step-by-step coverage of every panel and interaction in the WebUI.
Screenshots and GIFs live in `docs/`.

---

## 1. Top toolbar

| Control | What it does |
|---|---|
| **⚡ Auto-connect** | Picks the FTDI dev-kit, port=1 (BDBUS), tap (`efx_ti` / `efx`), USER channel from profile — one click. |
| **Disconnect** | Tears down the JTAG session. |
| **…** | Toggles the manual JTAG fields (Devices, port, TAP, USER, Manual Connect). Use only when Auto-connect can't disambiguate (e.g. multiple FTDIs). |
| **VIO: Refresh / Apply outputs / auto-poll** | Read all VIO probes, write VIO outputs, or poll automatically every 500 ms. |
| **LA: ▶ Run / ▶▶ Run-imm / ■ Stop** | Arm and read with trigger / immediate / abort. The "▶ Run" path waits for the trigger; "▶▶ Run-imm" fires the trigger now. When the Setup drawer is closed the form's last-saved values are used. |
| **continuous** | Loop Run+Read forever (lets you watch a live counter). |
| **VCD** | Download the current capture as a VCD for GTKWave. |
| **⚙ Setup** | Open the Trigger / Capture / Window drawer. |
| **🔍 Decoders** | Open the bus-decoder configuration drawer. |
| **View: VIO + LA / VIO only / LA only** | Hide cores that aren't in the loaded profile. Auto-gated when a core is absent. |
| **CONNECTED / DISCONNECTED pill** | Live link status, red on auto-detected JTAG failure. |

## 2. Profile bar

Just below the toolbar:

- **dropdown** — every `*.json` under the profile-dir that parses as a
  debug profile. Invalid files (e.g. `outflow/debug_profile.mark_debug.json`)
  are silently filtered out.
- **⟳** — re-scan the profile-dir.
- **📂 Browse…** — opens a native Windows file picker. The dialog is
  forced to the foreground via a Win32 `AttachThreadInput` trick;
  rapid clicks won't spawn duplicate dialogs.
- **debug_profile.json pill** — basename of the currently loaded profile.
- **LIVE JTAG / offline VCD** — data source indicator.

## 3. Setup drawer (⚙)

Three sections, all applied on the next ▶/▶▶ click.

### Trigger
- Pick the global op (AND / OR).
- For each LA probe: tick the row, choose an op (`==`, `!=`, rising,
  falling, …), enter the value.
- `skip_count` is clamped to ≥ 1 on the server side (the RTL never
  fires when it's 0).

### Capture condition (BASIC mode)
- Only fires if the profile was built with `capture_control: true`.
- Same probe-list / op format as Trigger. Samples that don't match
  are not written into the LA's FIFO.
- `ALWAYS` mode bypasses the filter — every cycle is captured.

### Window
- **trig_pos** — sample index where the trigger lands (0-based).
- **window_depth** — power-of-2 ≤ `data_depth`. Any other value is
  silently snapped to the largest valid `≤`.
- **num_window** — split the buffer into N segments, each with its own
  trigger. `>1` makes the wave panel paint alternating window tints
  and a "T@N" marker per window.

## 4. Decoders drawer (🔍)

For AXI-Lite, AXI-Full and AXI-Stream:

- **🔍 Auto-detect** — scans LA probe names by suffix (`awvalid`,
  `awready`, `awlen`, `tvalid`, `tdata`, …) and groups them by common
  prefix. Adds decoders that don't already exist by name OR by
  signal-set.
- Each decoder row has:
  - Enable checkbox (toggle live).
  - **✕** remove.
  - List of mapped `key=probe_name` pairs.
- **💾 Save to profile** — writes the current `decoders:` array back
  into the active `debug_profile.json`.

When a decoder is enabled and a capture exists, its bus row appears at
the top of the LA section (▶/▼ glyph for collapse), and its mapped
probes are rendered **indented** underneath it. Transactions are drawn
as coloured capsules over the wave area at each probe's row position.

## 5. Wave panel

| Interaction | Effect |
|---|---|
| **left-click** | Place primary cursor (yellow), text reading "@N" at top. |
| **Alt + left-click** | Place secondary cursor (magenta dashed). |
| **left-drag → left** | Rubber-band zoom into the selection. |
| **left-drag → right** | Reset zoom to fit. |
| **right-drag** | Pan horizontally + vertically. The signals panel scrolls in sync. |
| **right-click (no drag)** | Context menu (when over a signal-name row); a pan that crossed ≥5 px suppresses the menu. |
| **Ctrl + wheel** | Zoom around cursor x. |
| **wheel** | Scroll horizontally. |

A green dashed line + "T@N" capsule marks each window's trigger
position. A 1-px accent-blue line spans the wave panel at every
user-inserted divider, lining up with the divider in the signal-name
column.

## 6. Signal-name panel

| Interaction | Effect |
|---|---|
| **click bus row (▶/▼)** | Collapse / expand the decoder's member signals. |
| **eye 👁 icon** | Hide that signal (and any bus capsules drawn on it). The LA header gets a "+N hidden" badge that restores all. |
| **drag-and-drop** | Reorder un-grouped signals or whole bus rows. Decoder members can't be dragged; disable the decoder first. |
| **right-click signal** | Hide / copy name / insert divider above-below / remove user-divider / show all hidden. |
| **right-click bus row** | Collapse-or-expand / disable decoder / remove decoder. |
| **right-click divider** | Remove this divider. |
| **right-click empty area** | Show-all-hidden / collapse-all / expand-all / clear-all-user-dividers. |

Dividers come in three flavours:

- **Auto (prefix change)** — 4-px gradient line whenever the signal-name
  prefix token changes (`axil_*` → `axi_*` → `as_*`). Pure decoration.
- **Major** — 6-px accent-blue between decoder members and the
  un-grouped section.v
- **User** — 3-px accent-blue inserted via right-click; also draws a
  1-px continuation line across the wave panel.

## 7. Drag-and-drop VCD

Drop a `.vcd` file onto the wave panel to view it offline. The "LIVE
JTAG" pill flips to "offline VCD". The wave panel renders the dumped
signals without touching the FPGA.

## 8. Keyboard shortcuts

- **Escape** — close any open context menu.
- (More to come — file requests.)

## 9. Decoder transaction labels — what's in them

| Bus | Label format |
|---|---|
| AXI-Lite WR | `WR 0xAA = 0xDEADBEEF (resp=N if non-zero)` |
| AXI-Lite RD | `RD 0xAA → 0xDEADBEEF (resp=N)` |
| AXI-Full WR | `WR burst @0xAAA len=N [d0, d1, …]` |
| AXI-Full RD | `RD burst @0xAAA len=N → [d0, d1, …]` |
| AXI-Stream  | `frame[N] d0, d1, …` (or `partial …(N beats, no TLAST)`) |

Hover a capsule to highlight the bus's member rows (planned, not yet
landed).

