"""Draw the app icons (PNG and SVG) with the standard library only.

    python scripts/make_icons.py

The mark: three white bars on oxford blue with an orange line pressing down on them (a headwind).
Shapes are in a 32 x 32 design grid and rasterized with 4 x 4 supersampling.
"""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "site" / "icons"
BLUE, WHITE, ORANGE = (11, 31, 75), (255, 255, 255), (244, 114, 48)

BARS = [(7, 17, 4, 8), (14, 11, 4, 14), (21, 14, 4, 11)]
LINE = ((5, 9.5), (27, 6), 1.2)  # endpoints and half-thickness


def in_rrect(x, y, rx, ry, w, h, r):
    if not (rx <= x <= rx + w and ry <= y <= ry + h):
        return False
    cx = min(max(x, rx + r), rx + w - r)
    cy = min(max(y, ry + r), ry + h - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_capsule(x, y, a, b, t):
    (ax, ay), (bx, by) = a, b
    dx, dy = bx - ax, by - ay
    k = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
    px, py = ax + k * dx, ay + k * dy
    return (x - px) ** 2 + (y - py) ** 2 <= t * t


def color_at(x, y, rounded: bool, scale: float, offset: float):
    """Design-grid point -> RGBA (None = transparent)."""
    gx, gy = (x - offset) / scale, (y - offset) / scale
    if rounded and not in_rrect(x, y, 0, 0, 32, 32, 7):
        return None
    if in_capsule(gx, gy, *LINE):
        return ORANGE
    for bx, by, bw, bh in BARS:
        if in_rrect(gx, gy, bx, by, bw, bh, 1):
            return WHITE
    return BLUE


def render(size: int, rounded: bool, safe: float = 1.0) -> bytes:
    """PNG bytes. safe < 1 shrinks the mark toward the centre (maskable icons keep it inside the safe zone)."""
    raw = b"".join(b"\x00" + bytes(r) for r in rgba(size, rounded, safe))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def rgba(size: int, rounded: bool, safe: float = 1.0) -> list[bytearray]:
    """Rows of RGBA pixels, top to bottom."""
    ss = 4
    scale, offset = safe, 16 * (1 - safe)
    rows = []
    for py in range(size):
        row = bytearray()
        for px in range(size):
            r = g = b = a = 0
            for sy in range(ss):
                for sx in range(ss):
                    x = (px + (sx + 0.5) / ss) * 32 / size
                    y = (py + (sy + 0.5) / ss) * 32 / size
                    c = color_at(x, y, rounded, scale, offset)
                    if c:
                        r += c[0]; g += c[1]; b += c[2]; a += 1
            n = ss * ss
            if a:
                row += bytes((r // a, g // a, b // a, round(255 * a / n)))
            else:
                row += b"\x00\x00\x00\x00"
        rows.append(row)
    return rows


def dib(size: int) -> bytes:
    """Classic icon image (BITMAPINFOHEADER + 32-bit BGRA bottom-up + AND mask), which every Windows API accepts."""
    rows = rgba(size, True)
    head = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, 0, 0, 0, 0, 0)
    pix = b"".join(bytes(b for i in range(0, len(r), 4) for b in (r[i + 2], r[i + 1], r[i], r[i + 3])) for r in reversed(rows))
    stride = ((size + 31) // 32) * 4
    mask = b"\x00" * stride * size  # alpha channel carries transparency
    return head + pix + mask


SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
<rect width="32" height="32" rx="7" fill="#0b1f4b"/>
<rect x="7" y="17" width="4" height="8" rx="1" fill="#fff"/><rect x="14" y="11" width="4" height="14" rx="1" fill="#fff"/>
<rect x="21" y="14" width="4" height="11" rx="1" fill="#fff"/>
<path d="M5 9.5 27 6" stroke="#f47230" stroke-width="2.4" stroke-linecap="round"/>
</svg>
"""


def ico(pngs: dict[int, bytes]) -> bytes:
    """Windows .ico: classic bitmaps for the small sizes, PNG for 256 px."""
    sizes = sorted(pngs)
    head = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries, blobs = b"", b""
    for s in sizes:
        data = pngs[s]
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(data), offset + len(blobs))
        blobs += data
    return head + entries + blobs


def main(only_ico: bool = False):
    OUT.mkdir(parents=True, exist_ok=True)
    if not only_ico:
        (OUT / "favicon.svg").write_text(SVG, encoding="utf-8")
        jobs = {"favicon-32.png": (32, True, 1.0), "apple-touch-icon.png": (180, False, 1.0), "icon-192.png": (192, True, 1.0),
                "icon-512.png": (512, True, 1.0), "icon-maskable-512.png": (512, False, 0.72), "app-256.png": (256, True, 1.0)}
        for name, (size, rounded, safe) in jobs.items():
            (OUT / name).write_bytes(render(size, rounded, safe))
            print("wrote", name)
    (OUT / "app.ico").write_bytes(ico({s: (render(s, True) if s >= 256 else dib(s)) for s in (16, 24, 32, 48, 64, 128, 256)}))
    print("wrote app.ico")


if __name__ == "__main__":
    import sys
    main(only_ico="--ico" in sys.argv)
