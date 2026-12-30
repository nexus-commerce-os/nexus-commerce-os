"""
Renders HonestTotal's raster brand assets from the one vector definition below.

WHY THIS IS A SCRIPT AND NOT A BUILD STEP
The outputs are committed as files. This script exists so the geometry is
recorded rather than hand-tweaked in a bitmap editor, and so a palette change
is a one-line edit followed by a re-run -- but it is NEVER run in CI. It needs
Python 3 with Pillow, which the Node toolchain does not have, and a build that
regenerated a PNG on every run would make the artifact digest move for no
reason.

Run it by hand, from apps/web:
    python scripts/brand/render-brand-assets.py

WHAT IS ORIGINAL HERE
Every shape is defined in this file as polygon coordinates. Nothing is traced,
sampled, or derived from merchant artwork. The wordmark is set in the same
system font stack the site itself asks for (`system-ui, 'Segoe UI', ...`), so
the sharing image reads as the same typeface a Windows visitor already sees.
Rendering text with an installed system font is ordinary licensed use of that
font; no font file is redistributed by this repository.

WHAT THE SHARING IMAGE MAY SAY
Only facts that hold regardless of catalogue state. It carries the brand name,
the promise, and the one rule -- no product count, no price, no merchant name,
no comparison claim. INC-0009 is the reason: a static asset cannot be kept in
step with a live catalogue, so it must not assert anything the catalogue could
contradict an hour later.
"""

from __future__ import annotations

import os
import sys

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:  # pragma: no cover - operator feedback, not a code path
    sys.exit("Pillow is required: python -m pip install Pillow")

# --------------------------------------------------------------------- palette
DEEP_JADE = (9, 44, 37)
EMERALD = (7, 150, 105)
SOFT_MINT = (228, 242, 235)
WARM_IVORY = (250, 250, 245)
MUTED = (156, 189, 176)
FACET_LINE = (14, 58, 48)

# ------------------------------------------------------------------- geometry
#
# The mark is a cut gem, stated once in a 32x32 box and scaled everywhere else.
#
#   table   y =  6.5, x = 11.5 .. 20.5   (the flat top)
#   girdle  y = 14.0, x =  4.5 .. 27.5   (the widest line)
#   culet   (16.0, 26.5)                 (the point)
#
# Crown above the girdle in mint, pavilion below it in emerald: two solid
# shapes, so the mark still reads as a gem at 16 pixels where any outline
# would turn to mud.
BOX = 32.0
CROWN = [(11.5, 6.5), (20.5, 6.5), (27.5, 14.0), (4.5, 14.0)]
PAVILION = [(4.5, 14.0), (27.5, 14.0), (16.0, 26.5)]
# Pavilion facets only. The crown is left as one solid plane: the three
# vertical lines a brilliant cut would have there read as a goalpost at icon
# sizes, which is how the first draft of this mark failed.
FACETS = [
    ((11.1, 14.0), (16.0, 26.5)),
    ((20.9, 14.0), (16.0, 26.5)),
]

SUPERSAMPLE = 4

# The gem's own bounding box inside the 32-unit frame. Sizes are expressed
# against THIS, not against the frame: the frame has empty margins above and
# below the gem, so scaling by it left the 16px favicon drawing a gem about
# eight pixels tall inside a sixteen-pixel tile.
GEM_X0, GEM_X1 = 4.5, 27.5
GEM_Y0, GEM_Y1 = 6.5, 26.5
GEM_W = GEM_X1 - GEM_X0
GEM_H = GEM_Y1 - GEM_Y0


def _placed(points, scale, ox, oy):
    return [((x - GEM_X0) * scale + ox, (y - GEM_Y0) * scale + oy) for x, y in points]


def draw_mark(draw: ImageDraw.ImageDraw, width: float, cx: float, cy: float, facets: bool) -> None:
    """Draws the gem `width` pixels wide, centred on (cx, cy)."""
    scale = width / GEM_W
    ox = cx - width / 2.0
    oy = cy - (GEM_H * scale) / 2.0
    draw.polygon(_placed(CROWN, scale, ox, oy), fill=SOFT_MINT)
    draw.polygon(_placed(PAVILION, scale, ox, oy), fill=EMERALD)
    if facets:
        line = max(1, round(scale * 0.62))
        for a, b in FACETS:
            (ax, ay), (bx, by) = _placed([a, b], scale, ox, oy)
            draw.line([(ax, ay), (bx, by)], fill=FACET_LINE, width=line)


def icon(size: int, *, radius_ratio: float, mark_ratio: float, facets: bool) -> Image.Image:
    """A square app icon: jade tile, rounded, with the mark centred."""
    s = size * SUPERSAMPLE
    image = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    radius = s * radius_ratio
    if radius > 0:
        draw.rounded_rectangle([0, 0, s - 1, s - 1], radius=radius, fill=DEEP_JADE)
    else:
        draw.rectangle([0, 0, s - 1, s - 1], fill=DEEP_JADE)
    draw_mark(draw, s * mark_ratio, s / 2.0, s / 2.0, facets)
    return image.resize((size, size), Image.LANCZOS)


# ------------------------------------------------------------------ typography
FONT_CANDIDATES = {
    "bold": ["segoeuib.ttf", "SegoeUI-Bold.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf"],
    "semibold": ["seguisb.ttf", "segoeuisl.ttf", "segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"],
    "regular": ["segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"],
}
FONT_DIRS = [
    r"C:\Windows\Fonts",
    "/usr/share/fonts/truetype/dejavu",
    "/Library/Fonts",
]


def load_font(weight: str, size: int) -> ImageFont.FreeTypeFont:
    for name in FONT_CANDIDATES[weight]:
        for directory in FONT_DIRS:
            path = os.path.join(directory, name)
            if os.path.exists(path):
                return ImageFont.truetype(path, size)
    sys.exit(f"no {weight} font found; looked for {FONT_CANDIDATES[weight]}")


def tracked_text(draw, xy, text, font, fill, tracking=0.0):
    """Draws `text` with per-character tracking and returns the advance."""
    x, y = xy
    for char in text:
        draw.text((x, y), char, font=font, fill=fill)
        x += draw.textlength(char, font=font) + tracking
    return x - xy[0]


def social_card(width=1200, height=630) -> Image.Image:
    """The Open Graph / Twitter card. Brand only -- no catalogue facts."""
    image = Image.new("RGB", (width, height), DEEP_JADE)
    draw = ImageDraw.Draw(image, "RGBA")

    # A soft emerald bloom in the lower right, built from concentric discs
    # because Pillow has no gradient primitive. Low alpha per ring so the
    # stack reads as light rather than as banding.
    cx, cy = width * 0.86, height * 0.84
    for step in range(44, 0, -1):
        r = step * 13
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=EMERALD + (3,))

    # Facet lines echoing the mark's crown angles.
    for i in range(7):
        x0 = width * 0.52 + i * 96
        draw.line([(x0, height), (x0 + 150, 0)], fill=FACET_LINE + (120,), width=2)

    draw_mark(draw, 176, 178, 182, facets=True)

    word = load_font("bold", 92)
    tag = load_font("semibold", 44)
    rule_font = load_font("regular", 30)

    tracked_text(draw, (90, 300), "HonestTotal", word, WARM_IVORY, tracking=-2.0)
    draw.line([(92, 430), (232, 430)], fill=EMERALD, width=5)
    draw.text((90, 460), "Save first. We earn later.", font=tag, fill=SOFT_MINT)
    draw.text((90, 528), "Commission never changes the order.", font=rule_font, fill=MUTED)
    return image


# ----------------------------------------------------------------------- main
def main() -> None:
    here = os.path.dirname(os.path.abspath(__file__))
    public = os.path.abspath(os.path.join(here, "..", "..", "public"))
    os.makedirs(public, exist_ok=True)

    def out(name: str) -> str:
        return os.path.join(public, name)

    # The favicon carries three sizes in one file. The 16px frame is drawn
    # WITHOUT facet lines: at that scale a 1px jade line across a 10px gem
    # removes more legibility than it adds.
    frames = [
        icon(48, radius_ratio=0.22, mark_ratio=0.76, facets=True),
        icon(32, radius_ratio=0.22, mark_ratio=0.78, facets=True),
        icon(16, radius_ratio=0.18, mark_ratio=0.88, facets=False),
    ]
    frames[0].save(out("favicon.ico"), format="ICO", sizes=[(48, 48), (32, 32), (16, 16)])

    # Apple squares the corners itself and applies its own mask, so this one
    # is full-bleed: a rounded tile here would show jade corners inside
    # Apple's rounding.
    icon(180, radius_ratio=0.0, mark_ratio=0.66, facets=True).convert("RGB").save(
        out("apple-touch-icon.png")
    )

    # Maskable icons: the mark stays inside the 80% safe circle Android crops to.
    icon(192, radius_ratio=0.0, mark_ratio=0.56, facets=True).convert("RGB").save(
        out("icon-192.png")
    )
    icon(512, radius_ratio=0.0, mark_ratio=0.56, facets=True).convert("RGB").save(
        out("icon-512.png")
    )

    social_card().save(out("og-default.png"), optimize=True)

    for name in (
        "favicon.ico",
        "apple-touch-icon.png",
        "icon-192.png",
        "icon-512.png",
        "og-default.png",
    ):
        print(f"{name}: {os.path.getsize(out(name))} bytes")


if __name__ == "__main__":
    main()
