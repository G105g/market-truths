"""Write the Windows version resource that PyInstaller stamps on MarketTruths.exe (Properties > Details)."""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from engine import __version__  # noqa: E402


def main(out: Path) -> None:
    nums = tuple(int(x) for x in __version__.split(".")[:3]) + (0,)
    text = f"""VSVersionInfo(
  ffi=FixedFileInfo(filevers={nums}, prodvers={nums}, mask=0x3f, flags=0x0, OS=0x40004,
                    fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904B0', [
      StringStruct('CompanyName', 'G105g'),
      StringStruct('FileDescription', 'Market Truths'),
      StringStruct('FileVersion', '{__version__}'),
      StringStruct('InternalName', 'MarketTruths'),
      StringStruct('LegalCopyright', 'Copyright 2026 G105g. Not investment advice.'),
      StringStruct('OriginalFilename', 'MarketTruths.exe'),
      StringStruct('ProductName', 'Market Truths'),
      StringStruct('ProductVersion', '{__version__}')])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
"""
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8")
    print(out)


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "build" / "version_info.txt")
