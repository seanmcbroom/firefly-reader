# Makes the static Noto Serif JP TTFs the Desktop popup draws with (GDI+ can load neither woff2 nor variable fonts).
# Run by hand after changing static/fonts/NotoSerifJP-subset.woff2:  python scripts/make-popup-fonts.py   (needs fonttools + brotli)
# Writes static/fonts/NotoSerifJP-Regular.ttf (wght 400) and NotoSerifJP-Bold.ttf (wght 700), one family for GDI+.
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

FONTS = Path(__file__).resolve().parent.parent / "static" / "fonts"
FAMILY = "Noto Serif JP"

for style, weight in (("Regular", 400), ("Bold", 700)):
    font = instantiateVariableFont(TTFont(FONTS / "NotoSerifJP-subset.woff2"), {"wght": weight})
    font.flavor = None  # plain TTF
    bold = style == "Bold"
    names = font["name"]
    for rec in list(names.names):
        if rec.nameID in (16, 17, 21, 22, 25):  # typographic / WWS names would split the family again
            names.removeNames(nameID=rec.nameID)
    full, ps = f"{FAMILY} {style}", f"NotoSerifJP-{style}"
    for nid, text in ((1, FAMILY), (2, style), (3, f"{ps};blueberry"), (4, full), (6, ps)):
        names.setName(text, nid, 3, 1, 0x409)
        names.setName(text, nid, 1, 0, 0)
    os2 = font["OS/2"]
    os2.usWeightClass = weight
    os2.fsSelection = (os2.fsSelection & ~0b1100001) | (0b100000 if bold else 0b1000000)  # BOLD (bit 5) or REGULAR (bit 6)
    font["head"].macStyle = 1 if bold else 0
    out = FONTS / f"NotoSerifJP-{style}.ttf"
    font.save(out)
    print(f"{out.name}: {out.stat().st_size / 1e6:.1f} MB")
