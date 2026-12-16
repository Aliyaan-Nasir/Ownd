"""
The Ownd mark: a coin with a play button cut through it, and the next coin behind it. Pay as you play.

The colours are read from the web app's design tokens (apps/web/app/tokens.css), never re-typed here, so the mark,
the site and the README art cannot disagree. The geometry lives here once, on a 32-unit grid: the SVG paths below are
what apps/web/components/Logo.tsx and apps/web/app/icon.svg draw, and `render_mark` draws the same shapes with Pillow
for the raster icons and the README art.

Geometry, and why:
- Two coins of radius 8, centres 6 apart on the middle line, so the pair spans x 5 to 27 and is centred on the grid.
- The front coin's play cut is a plain triangle whose centroid sits a hair right of the coin's centre, because a play
  triangle centred on its bounding box looks left-heavy.
- The back coin is drawn as a crescent: its circle minus the front coin grown by a 0.9 gap. Drawing it whole behind a
  stroked front coin instead would show the back coin through the play cut, and a stroke only works on one background.
"""

from __future__ import annotations

import math
import re
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
TOKENS = ROOT / "apps/web/app/tokens.css"


def token(name: str) -> str:
    """A colour from the web app's tokens.css, as #RRGGBB."""
    match = re.search(rf"--{re.escape(name)}:\s*(#[0-9a-fA-F]{{6}})\s*;", TOKENS.read_text())
    if not match:
        raise SystemExit(f"ERROR: --{name} is not a #RRGGBB token in {TOKENS}")
    return match.group(1).upper()


INK = token("text-1")  # near-black: the tile, and the front coin on light pages
PAPER = token("surface")  # white: the front coin on the tile and on dark pages
ACCENT = token("accent")  # gold: the next coin

GRID = 32
FRONT = (13.0, 16.0, 8.0)  # cx, cy, r
BACK = (19.0, 16.0, 8.0)
GAP = 0.9
PLAY = ((10.8, 12.0), (17.6, 16.0), (10.8, 20.0))
TILE_RADIUS = 8
TILE_SCALE = 0.86  # the pair inside the tile, with a margin like any app icon


def _crescent_points() -> tuple[tuple[float, float], tuple[float, float]]:
    (bx, by, r1), (fx, _, r0) = BACK, FRONT
    r2 = r0 + GAP
    d = bx - fx
    x = (d * d + r2 * r2 - r1 * r1) / (2 * d)
    h = math.sqrt(r2 * r2 - x * x)
    return (fx + x, by - h), (fx + x, by + h)


def _n(v: float) -> str:
    return f"{v:.2f}".rstrip("0").rstrip(".")


def svg_paths() -> tuple[str, str]:
    """(front coin with the play cut, back crescent) as SVG path data on the 32 grid."""
    fx, fy, r = FRONT
    front = (
        f"M{_n(fx - r)} {_n(fy)}A{_n(r)} {_n(r)} 0 1 0 {_n(fx + r)} {_n(fy)}A{_n(r)} {_n(r)} 0 1 0 {_n(fx - r)} {_n(fy)}Z"
        f"M{_n(PLAY[0][0])} {_n(PLAY[0][1])}L{_n(PLAY[1][0])} {_n(PLAY[1][1])}L{_n(PLAY[2][0])} {_n(PLAY[2][1])}Z"
    )
    (x1, y1), (x2, y2) = _crescent_points()
    rb, rg = BACK[2], FRONT[2] + GAP
    back = f"M{_n(x1)} {_n(y1)}A{_n(rb)} {_n(rb)} 0 1 1 {_n(x2)} {_n(y2)}A{_n(rg)} {_n(rg)} 0 0 0 {_n(x1)} {_n(y1)}Z"
    return front, back


def icon_svg() -> str:
    """The tile icon (favicon), ink tile with a white coin and a gold coin."""
    front, back = svg_paths()
    c = GRID / 2
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {GRID} {GRID}">'
        f'<rect width="{GRID}" height="{GRID}" rx="{TILE_RADIUS}" fill="{INK}"/>'
        f'<g transform="translate({_n(c)} {_n(c)}) scale({TILE_SCALE}) translate(-{_n(c)} -{_n(c)})">'
        f'<path d="{back}" fill="{ACCENT}"/><path d="{front}" fill="{PAPER}" fill-rule="evenodd"/></g></svg>\n'
    )


def render_mark(size: int, *, tile: bool, front: str = PAPER, back: str = ACCENT, rounded: bool = True) -> Image.Image:
    """The mark as an RGBA image `size` px square, drawn at 4x and reduced (Pillow has no antialiasing)."""
    big = size * 4
    unit = big / GRID
    scale = TILE_SCALE if tile else 1.0
    c = GRID / 2

    def p(x: float, y: float) -> tuple[float, float]:
        return ((c + (x - c) * scale) * unit, (c + (y - c) * scale) * unit)

    def circle(draw: ImageDraw.ImageDraw, cx: float, cy: float, r: float, fill: int) -> None:
        x0, y0 = p(cx - r, cy - r)
        x1, y1 = p(cx + r, cy + r)
        draw.ellipse((x0, y0, x1, y1), fill=fill)

    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    if tile:
        ImageDraw.Draw(image).rounded_rectangle(
            (0, 0, big - 1, big - 1), radius=round(TILE_RADIUS * unit) if rounded else 0, fill=INK
        )
    back_mask = Image.new("L", (big, big), 0)
    d = ImageDraw.Draw(back_mask)
    circle(d, *BACK, 255)
    circle(d, FRONT[0], FRONT[1], FRONT[2] + GAP, 0)
    image.paste(Image.new("RGBA", (big, big), back), (0, 0), back_mask)
    front_mask = Image.new("L", (big, big), 0)
    d = ImageDraw.Draw(front_mask)
    circle(d, *FRONT, 255)
    d.polygon([p(x, y) for x, y in PLAY], fill=0)
    image.paste(Image.new("RGBA", (big, big), front), (0, 0), front_mask)
    return image.resize((size, size), Image.LANCZOS)
