"""Profile-directory scan + Win32 file-picker dialog wrapper.

Both helpers run on the Windows host (the dialog is PowerShell-driven;
ProfileBrowser just walks a directory).  Neither touches the JTAG link.
"""
from __future__ import annotations
import subprocess
from pathlib import Path

from efx_dbg.define import DebugProfileBuilder


# ---------------------------------------------------------------------------
# Native Windows file picker
# ---------------------------------------------------------------------------
def browse_dialog(initial_dir: str, timeout_s: float = 600.0) -> str:
    """Pop a native Windows OpenFileDialog and return the selected path
    (or "" if the user cancelled).

    Uses a Win32 AttachThreadInput hack to bring the dialog to the
    foreground — without it the dialog appears behind the browser and
    the user has no taskbar entry to surface it (the parent form has
    `ShowInTaskbar = $false`).
    """
    init = initial_dir.replace("'", "''")
    ps = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms | Out-Null
$sig = @"
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
[DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
"@
$w = Add-Type -Name FG -Namespace W32 -MemberDefinition $sig -PassThru

$o = New-Object System.Windows.Forms.Form -Property @{
    TopMost = $true; ShowInTaskbar = $false
    FormBorderStyle = 'FixedToolWindow'
    StartPosition = 'Manual'; Location = '-10000,-10000'
    Size = '1,1'
}
$o.Show(); $o.Activate()

$fg = $w::GetForegroundWindow()
$fgT = $w::GetWindowThreadProcessId($fg, [IntPtr]::Zero)
$myT = $w::GetCurrentThreadId()
$w::AttachThreadInput($fgT, $myT, $true) | Out-Null
$w::BringWindowToTop($o.Handle)        | Out-Null
$w::ShowWindow($o.Handle, 5)           | Out-Null
$w::SetForegroundWindow($o.Handle)     | Out-Null
$w::AttachThreadInput($fgT, $myT, $false) | Out-Null
[System.Windows.Forms.Application]::DoEvents()

$f = New-Object System.Windows.Forms.OpenFileDialog
$f.Filter = 'Debug profile (*.json)|*.json|All files (*.*)|*.*'
$f.Title  = 'Select Efinix debug profile'
$f.InitialDirectory = '%INIT%'
$r = $f.ShowDialog($o)
$o.Close()
if ($r -eq 'OK') { $f.FileName } else { '' }
""".replace("%INIT%", init)

    out = subprocess.run(
        ["powershell", "-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", ps],
        check=True, capture_output=True, text=True, timeout=timeout_s)
    return out.stdout.strip()


# ---------------------------------------------------------------------------
# Profile directory scanner
# ---------------------------------------------------------------------------
class ProfileBrowser:
    """Walks a directory and lists every `*.json` that parses as a
    debug profile.  Files that fail to parse (Efinity intermediates,
    arbitrary JSON, …) are silently dropped from the listing so the
    dropdown stays clean."""

    def __init__(self, root: Path):
        self.root = root.resolve()

    def list(self) -> list[dict]:
        out = []
        for p in sorted(self.root.rglob("*.json")):
            if not p.is_file():
                continue
            try:
                profile, _w = DebugProfileBuilder.from_file(str(p))
                cores = [
                    {"name": c.get_name(), "type": c.get_type()}
                    for c in profile.list_cores()
                ]
            except Exception:
                continue   # not a debug profile, skip
            out.append({
                "path": str(p.resolve()),
                "name": str(p.relative_to(self.root)) if p.is_relative_to(self.root) else p.name,
                "valid": True,
                "cores": cores,
            })
        return out
