"""Market Truths for Windows: a native window around the same screens as the phone app.

The program serves the bundled screens from a private local web server (127.0.0.1 only), runs the
data engine itself every hour in the background, and keeps its data, cache and settings in
%LOCALAPPDATA%\\MarketTruths. No AI, no accounts, no telemetry.
"""
from __future__ import annotations

import json
import logging
import logging.handlers
import os
import re
import shutil
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

if getattr(sys, "frozen", False):
    BUNDLE = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
else:
    BUNDLE = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(BUNDLE))

from engine import __version__, build as engine_build, config  # noqa: E402

SITE = BUNDLE / "site"
HOME = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "MarketTruths"
DATA = HOME / "data"
CACHE = HOME / "cache"
SETTINGS = HOME / "settings.json"
DEFAULTS = {"refresh_minutes": 60, "sec_contact": ""}

log = logging.getLogger("market-truths")


def setup_logging():
    HOME.mkdir(parents=True, exist_ok=True)
    h = logging.handlers.RotatingFileHandler(HOME / "log.txt", maxBytes=1_000_000, backupCount=2, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(h)
    log.setLevel(logging.INFO)


def load_settings() -> dict:
    try:
        return {**DEFAULTS, **json.loads(SETTINGS.read_text(encoding="utf-8"))}
    except (OSError, ValueError):
        return dict(DEFAULTS)


def save_settings(s: dict):
    SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS.with_suffix(".tmp")
    tmp.write_text(json.dumps(s, indent=1), encoding="utf-8")
    os.replace(tmp, SETTINGS)


def seed_data():
    """First run: copy the data that shipped with the program so the window opens with numbers at once."""
    DATA.mkdir(parents=True, exist_ok=True)
    seed = SITE / "data"
    if not (DATA / "latest.json").exists() and seed.exists():
        for f in seed.glob("*.json"):
            shutil.copy2(f, DATA / f.name)
        log.info("seeded data from the installer copy")


# ---------------------------------------------------------------- local web server

SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
DEVICE_NAMES = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


class Handler(SimpleHTTPRequestHandler):
    """Serves /data/* from the user's data folder and everything else from the bundled site. GET and HEAD only."""

    def translate_path(self, path):
        clean = urllib.parse.unquote(path.split("?", 1)[0].split("#", 1)[0])
        parts = [p for p in clean.split("/") if p]
        is_data = parts[:1] == ["data"]
        root = DATA if is_data else SITE
        rel = parts[1:] if is_data else parts
        # A purely lexical check: every name is letters, digits, dots, dashes or underscores, starts with a
        # letter or digit (so no "." or ".."), has no slash or backslash, and is not a Windows device name.
        # Path.resolve() is not used: Windows can redirect %LOCALAPPDATA% for a process started by a
        # packaged app, which moves the resolved path outside the folder and would hide real files.
        if any(not SAFE_NAME.match(p) or p.split(".")[0].upper() in DEVICE_NAMES for p in rel):
            return str(root / "__nope__")
        return str(root.joinpath(*rel)) if rel else str(root)

    def list_directory(self, path):  # never list a folder
        self.send_error(404)
        return None

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def log_message(self, fmt, *args):  # keep the log quiet
        pass

    def do_POST(self):  # noqa: N802
        self.send_error(405)


Handler.extensions_map.update({".js": "text/javascript", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".json": "application/json"})


def start_server() -> ThreadingHTTPServer:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(SITE)))
    threading.Thread(target=srv.serve_forever, name="web", daemon=True).start()
    log.info("serving on port %s", srv.server_address[1])
    return srv


# ---------------------------------------------------------------- data refresh

class Refresher:
    def __init__(self):
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.last = None

    def run_once(self) -> dict:
        with self.lock:
            s = load_settings()
            t0 = time.time()
            try:
                summary = engine_build.build(str(DATA), str(CACHE), (s.get("sec_contact") or "").strip() or None, False, log=log.info)
                self.last = {"ok": True, "at": time.time(), "seconds": round(time.time() - t0, 1),
                             "sources_failed": summary.get("sources_failed", 0)}
            except Exception as e:  # noqa: BLE001 - the window must keep working on a bad run
                log.exception("build failed")
                self.last = {"ok": False, "at": time.time(), "error": f"{type(e).__name__}: {e}"}
            return self.last

    def loop(self):
        time.sleep(3)  # let the window paint first
        while True:
            age_min = None
            try:
                age_min = (time.time() - (DATA / "latest.json").stat().st_mtime) / 60
            except OSError:
                pass
            every = max(15, int(load_settings().get("refresh_minutes") or 60))
            if age_min is None or age_min >= every - 1:
                self.run_once()
            self.wake.wait(timeout=60)
            self.wake.clear()


# ---------------------------------------------------------------- API for the page (window.pywebview.api)

class Api:
    def __init__(self, refresher: Refresher):
        self._r = refresher
        self._window = None

    def refresh_now(self):
        return self._r.run_once()

    def get_settings(self):
        return load_settings()

    def set_settings(self, values):
        s = load_settings()
        if isinstance(values, dict):
            if "refresh_minutes" in values:
                s["refresh_minutes"] = max(15, min(24 * 60, int(values["refresh_minutes"])))
            if "sec_contact" in values:
                s["sec_contact"] = str(values["sec_contact"])[:120]
        save_settings(s)
        self._r.wake.set()
        return s

    def save_file(self, name, text):
        import webview
        safe = "".join(c for c in str(name) if c.isalnum() or c in "-_. ")[:120] or "Market-Truths.html"
        downloads = Path.home() / "Downloads"
        try:
            picked = self._window.create_file_dialog(webview.FileDialog.SAVE, directory=str(downloads), save_filename=safe,
                                                     file_types=("Web page (*.html)",))
        except Exception:  # noqa: BLE001 - fall back to the Downloads folder
            picked = None
        if picked is None:
            return None
        path = Path(picked[0] if isinstance(picked, (list, tuple)) else picked)
        path.write_text(text, encoding="utf-8")
        return str(path)

    def check_update(self):
        try:
            req = urllib.request.Request(config.PAGES_URL + "data/version.json", headers={"User-Agent": f"MarketTruths/{__version__}"})
            with urllib.request.urlopen(req, timeout=10) as r:
                latest = json.loads(r.read().decode("utf-8")).get("version")
        except Exception:  # noqa: BLE001 - offline or site not published yet
            return {"newer": False, "current": __version__}

        def parts(v):
            return tuple(int(x) for x in str(v).split(".")[:3] if x.isdigit())
        return {"newer": bool(latest) and parts(latest) > parts(__version__), "latest": latest, "current": __version__,
                "url": config.REPO_URL + "/releases/latest"}


# ---------------------------------------------------------------- Windows helpers

_MUTEX = None


def single_instance() -> bool:
    """True when no other copy is running; otherwise bring the open window forward."""
    global _MUTEX
    if os.name != "nt":
        return True
    import ctypes
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    u32 = ctypes.WinDLL("user32", use_last_error=True)
    k32.CreateMutexW.restype = ctypes.c_void_p
    _MUTEX = k32.CreateMutexW(None, False, r"Local\MarketTruths.SingleInstance")
    if ctypes.get_last_error() != 183:  # ERROR_ALREADY_EXISTS
        return True
    hwnd = u32.FindWindowW(None, "Market Truths")
    if hwnd:
        u32.ShowWindow(hwnd, 9 if u32.IsIconic(hwnd) else 5)  # SW_RESTORE if minimized, else SW_SHOW
        u32.SetForegroundWindow(hwnd)
    return False


def window_geometry() -> tuple[int, int, bool]:
    """Window size in logical pixels, and whether to open maximized on a small or heavily scaled screen."""
    w, h, maximize = 1320, 900, False
    if os.name != "nt":
        return w, h, maximize
    try:
        import ctypes
        from ctypes import wintypes
        u32 = ctypes.windll.user32
        u32.SetProcessDPIAware()  # the same awareness pywebview asks for
        r = wintypes.RECT()
        u32.SystemParametersInfoW(0x0030, 0, ctypes.byref(r), 0)  # SPI_GETWORKAREA, physical pixels
        scale = (u32.GetDpiForSystem() or 96) / 96
        lw, lh = (r.right - r.left) / scale, (r.bottom - r.top) / scale
        if lw > 0 and lh > 0:
            w, h = int(min(w, lw * 0.92)), int(min(h, lh * 0.9))
            maximize = lw < 1440 or lh < 900
    except (AttributeError, OSError, ValueError):
        pass
    return w, h, maximize


def selftest() -> int:
    """Check the local server and one data build without opening a window (used after packaging)."""
    srv = start_server()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    ok = True
    for path in ("/index.html", "/js/app.js", "/data/latest.json", "/../../Windows/win.ini", "/data/../settings.json",
                 "/..%5c..%5cWindows%5cwin.ini", "/data/%2e%2e/settings.json", "/data/", "/data/CON", "/C:/Windows/win.ini"):
        try:
            with urllib.request.urlopen(base + path, timeout=10) as r:
                status = r.status
        except urllib.error.HTTPError as e:
            status = e.code
        expect = 200 if path in ("/index.html", "/js/app.js", "/data/latest.json") else 404
        line = f"selftest {path}: HTTP {status} (expected {expect})"
        print(line)
        log.info(line)
        ok &= status == expect
    res = Refresher().run_once()
    print("build:", res)
    log.info("selftest build: %s", res)
    srv.shutdown()
    return 0 if ok and res.get("ok") else 1


def main():
    setup_logging()
    log.info("Market Truths %s starting", __version__)
    seed_data()
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    if not single_instance():
        log.info("already running; brought the open window forward")
        return
    srv = start_server()
    refresher = Refresher()
    threading.Thread(target=refresher.loop, name="refresh", daemon=True).start()

    import webview
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
    webview.settings["ALLOW_DOWNLOADS"] = True
    api = Api(refresher)
    url = f"http://127.0.0.1:{srv.server_address[1]}/?app=win#/overview"
    width, height, maximize = window_geometry()
    win = webview.create_window("Market Truths", url, js_api=api, width=width, height=height, min_size=(400, 480),
                                maximized=maximize, background_color="#0b1f4b", text_select=True)
    api._window = win
    webview.start(private_mode=False, storage_path=str(HOME / "webview"), icon=str(SITE / "icons" / "app.ico"))
    srv.shutdown()


if __name__ == "__main__":
    main()
