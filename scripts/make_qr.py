"""Write site/icons/qr.svg: a QR code for the phone app's address (needs the qrcode package).

    python scripts/make_qr.py
"""
from pathlib import Path
import sys

import qrcode
import qrcode.image.svg

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from engine import config  # noqa: E402

img = qrcode.make(config.PAGES_URL, image_factory=qrcode.image.svg.SvgPathFillImage, box_size=10, border=2,
                  error_correction=qrcode.constants.ERROR_CORRECT_M)
out = ROOT / "site" / "icons" / "qr.svg"
img.save(str(out))
print("wrote", out, "for", config.PAGES_URL)
