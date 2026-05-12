"""Entry point: `python -m wavedeck` (or via `run_server.bat`)."""
from __future__ import annotations
import argparse
import logging
from http.server import ThreadingHTTPServer
from pathlib import Path

from .http_api import Handler
from .profile import ProfileBrowser
from .state import IlaState

LOG = logging.getLogger("wavedeck")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", required=True, help="initial debug_profile.json")
    ap.add_argument("--profile-dir",
                    help="directory to scan for *.json profiles (default: parent of --profile)")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8080)
    args = ap.parse_args()

    logging.basicConfig(level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    profile_path = Path(args.profile).resolve()
    profile_dir  = Path(args.profile_dir).resolve() if args.profile_dir else profile_path.parent

    Handler.state   = IlaState(profile_path)
    Handler.browser = ProfileBrowser(profile_dir)
    LOG.info("Profile  : %s", profile_path)
    LOG.info("Profile dir: %s", profile_dir)
    LOG.info("Cores    : %s", [c["name"]+"("+c["type"]+")" for c in Handler.state.cores()])
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    LOG.info("WebUI listening at http://%s:%d", args.host, args.port)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        LOG.info("shutdown")
        Handler.state.disconnect()
        srv.shutdown()


if __name__ == "__main__":
    main()
