"""HTTP handler — routes `/api/*` to IlaState methods, plus serves
the static UI files from `static/`.
"""
from __future__ import annotations
import base64
import json
import logging
import subprocess
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, parse_qs

from .bits import is_link_error
from .profile import ProfileBrowser, browse_dialog
from .state import IlaState

LOG = logging.getLogger("wavedeck")

# Static directory is shipped next to this module.
STATIC_DIR = Path(__file__).parent / "static"
STATIC_MIME = {
    ".html": "text/html; charset=utf-8",
    ".css":  "text/css; charset=utf-8",
    ".js":   "application/javascript; charset=utf-8",
    ".png":  "image/png",
    ".svg":  "image/svg+xml",
    ".ico":  "image/x-icon",
}


class Handler(BaseHTTPRequestHandler):
    state: IlaState     # active session  (set by main() at startup)
    browser: ProfileBrowser  # available profiles

    # ---- response helpers ----------------------------------------------
    def _json(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _err(self, exc):
        LOG.exception("api error")
        payload = {"error": type(exc).__name__, "message": str(exc)}
        if is_link_error(exc):
            self.state.auto_disconnect(f"{type(exc).__name__}: {exc}")
            payload["auto_disconnected"] = True
            self._json(503, payload)
            return
        self._json(500, payload)

    def _send_static(self, rel: str) -> bool:
        """Serve a file from STATIC_DIR. Returns True if handled."""
        # Defend against path traversal — only relative paths inside STATIC_DIR.
        target = (STATIC_DIR / rel.lstrip("/")).resolve()
        try:
            target.relative_to(STATIC_DIR.resolve())
        except ValueError:
            return False
        if not target.is_file():
            return False
        mime = STATIC_MIME.get(target.suffix, "application/octet-stream")
        body = target.read_bytes()
        self.send_response(200)
        self.send_header("content-type", mime)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        return True

    # ---- GET ------------------------------------------------------------
    def do_GET(self):  # noqa: N802
        try:
            url = urlparse(self.path); p = url.path; qs = parse_qs(url.query)

            # Static files: / → index.html, /style.css, /app.js, /favicon.ico, …
            if p in ("/", "/index.html"):
                if self._send_static("index.html"): return
            elif not p.startswith("/api/"):
                if self._send_static(p): return

            if p == "/api/devices":   return self._json(200, self.state.list_devices())
            if p == "/api/cores":     return self._json(200, self.state.cores())
            if p == "/api/decoders":  return self._json(200, self.state.decoders())
            if p == "/api/status":
                ping = qs.get("ping", ["0"])[0] in ("1", "true", "True")
                return self._json(200, self.state.status(ping=ping))
            if p == "/api/profiles":  return self._json(200, self.browser.list())
            if p == "/api/profile/current":
                pp = self.state.profile_path
                return self._json(200, {"path": str(pp), "name": pp.name})

            parts = p.split("/")
            # /api/<kind>/<core>/<action>
            if len(parts) >= 5 and parts[1] == "api":
                kind, core, action = parts[2], parts[3], parts[4]
                if kind == "vio" and action == "read":
                    return self._json(200, self.state.vio_read(core))
                if kind == "la"  and action == "state":
                    return self._json(200, self.state.la_state(core))
                if kind == "la"  and action == "read":
                    return self._json(200, self.state.la_read(core))
                if kind == "la"  and action == "vcd":
                    vcd = self.state.la_vcd(core).encode()
                    self.send_response(200)
                    self.send_header("content-type", "text/plain; charset=utf-8")
                    self.send_header("content-disposition", f'attachment; filename="{core}.vcd"')
                    self.send_header("content-length", str(len(vcd)))
                    self.end_headers(); self.wfile.write(vcd); return
                if kind == "axi" and action == "read":
                    addr  = int(qs.get("addr",   ["0"])[0], 0)
                    ww    = int(qs.get("word_width", ["4"])[0])
                    count = int(qs.get("count", ["1"])[0])
                    return self._json(200, self.state.axi_read(core, addr, ww, count))
                if kind == "i2c_apb" and action == "read32":
                    sl   = int(qs.get("slave", ["0x42"])[0], 0)
                    addr = int(qs.get("addr",  ["0"])[0],   0)
                    return self._json(200, self.state.i2c_read32(core, sl, addr))
                if kind == "i2c_apb" and action == "info":
                    return self._json(200, self.state.i2c_info(core))
                if kind == "la"  and action == "settings":
                    return self._json(200, self.state.get_la_settings(core))
            self._json(404, {"error": "not found", "path": p})
        except Exception as e:
            self._err(e)

    # ---- POST -----------------------------------------------------------
    def do_POST(self):  # noqa: N802
        try:
            length = int(self.headers.get("content-length") or 0)
            raw = self.rfile.read(length) if length else b""
            body = json.loads(raw or b"{}")
            url = urlparse(self.path); p = url.path; qs = parse_qs(url.query)

            if p.startswith("/api/la/") and any(
                p.endswith(s) for s in ("/trigger", "/capture", "/window")):
                LOG.info("POST %s body=%s qs=%s", p, body, dict(qs))

            if p == "/api/profile/browse":
                # Single-instance: clicking Browse repeatedly while the
                # dialog is open would otherwise spawn N PowerShell
                # processes.  Guard with a non-blocking try-acquire.
                if not Handler.state.browse_lock.acquire(blocking=False):
                    return self._json(200, {"busy": True, "path": None})
                try:
                    path = browse_dialog(str(Handler.browser.root))
                    return self._json(200, {"path": path or None})
                except subprocess.CalledProcessError as e:
                    return self._json(500, {"error": "PowerShell", "message": (e.stderr or "").strip()[:500]})
                except Exception as e:
                    return self._json(500, {"error": type(e).__name__, "message": str(e)})
                finally:
                    Handler.state.browse_lock.release()
            if p == "/api/_dump":
                # Playwright self-test sink — page POSTs blobs we save
                # under <profile-dir>/_pw/ so headless results can be
                # read from disk without exposing any cross-origin endpoints.
                name = str(body.get("name") or "dump")
                if not name.replace("_","").replace("-","").replace(".","").isalnum():
                    return self._json(400, {"error": "bad name"})
                outdir = Path(Handler.browser.root) / "_pw"
                outdir.mkdir(exist_ok=True)
                if "png_b64" in body:
                    (outdir / (name + ".png")).write_bytes(base64.b64decode(body["png_b64"]))
                else:
                    (outdir / (name + ".json")).write_text(json.dumps(body, indent=2))
                return self._json(200, {"ok": True, "path": str(outdir / name)})
            if p == "/api/connect":
                return self._json(200, self.state.connect(**body))
            if p == "/api/connect/auto":
                return self._json(200, self.state.connect_auto())
            if p == "/api/disconnect":
                self.state.disconnect()
                return self._json(200, {"ok": True})
            if p == "/api/profile/select":
                new_path = Path(body["path"]).resolve()
                if not new_path.exists():
                    return self._json(404, {"error": "FileNotFound", "path": str(new_path)})
                self.state.disconnect()
                Handler.state = IlaState(new_path)
                LOG.info("Switched profile to %s", new_path)
                return self._json(200, {"ok": True, "path": str(new_path)})
            if p == "/api/decoders":
                return self._json(200, self.state.save_decoders(body.get("decoders", [])))

            parts = p.split("/")
            if len(parts) >= 5 and parts[1] == "api":
                kind, core, action = parts[2], parts[3], parts[4]
                if kind == "vio" and action == "write":
                    return self._json(200, self.state.vio_write(core, body.get("values", [])))
                if kind == "la"  and action == "run":
                    return self._json(200, self.state.la_run(core, immediate=bool(qs.get("immediate"))))
                if kind == "la"  and action == "stop":
                    return self._json(200, self.state.la_stop(core))
                if kind == "la"  and action == "run_and_read":
                    imm = qs.get("immediate", ["0"])[0] in ("1", "true", "True")
                    timeout = float(qs.get("timeout", ["8"])[0])
                    return self._json(200, self.state.la_run_and_read(core, immediate=imm, timeout_s=timeout))
                if kind == "la"  and action == "trigger":
                    return self._json(200, self.state.set_la_trigger(
                        core,
                        body.get("probes", []),
                        body.get("global_op", "AND")))
                if kind == "la"  and action == "capture":
                    return self._json(200, self.state.set_la_capture(
                        core,
                        body.get("probes", []),
                        body.get("global_op", "AND"),
                        body.get("mode", "BASIC")))
                if kind == "la"  and action == "window":
                    return self._json(200, self.state.set_la_window(
                        core,
                        trig_pos=body.get("trig_pos"),
                        window_depth=body.get("window_depth"),
                        num_window=body.get("num_window"),
                        skip_count=body.get("skip_count")))
                if kind == "axi" and action == "write":
                    return self._json(200, self.state.axi_write(
                        core,
                        addr=int(body["addr"]),
                        word_width=int(body["word_width"]),
                        data=[int(x) for x in body["data"]]))
                if kind == "i2c_apb" and action == "write32":
                    return self._json(200, self.state.i2c_write32(
                        core,
                        slave_addr=int(body["slave_addr"]),
                        addr=int(body["addr"]),
                        data=int(body["data"])))
            self._json(404, {"error": "not found", "path": p})
        except Exception as e:
            self._err(e)

    def log_message(self, fmt, *args):
        LOG.info("%s %s", self.address_string(), fmt % args)
