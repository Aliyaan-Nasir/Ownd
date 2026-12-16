"""
Writes every icon from tools/brand.py, so the favicon, the app icons and the README art share one mark.

    var/venv/bin/python -m tools.make_icons

Outputs (all committed):
- apps/web/app/icon.svg          favicon for modern browsers (Next.js serves it as the site icon)
- apps/web/app/favicon.ico       16, 32 and 48 px for everything else
- apps/web/app/apple-icon.png    180 px, full bleed (iOS rounds its own corners)
- assets/brand/mark.png          256 px tile, the source the README art pastes
- assets/brand/mark-coins.png    512 px, the coins alone on transparent, for dark pages
- assets/brand/mark-coins-light.png  512 px, the coins alone with an ink front coin, for light pages
"""

from __future__ import annotations

from tools.brand import INK, ROOT, icon_svg, render_mark


def main() -> int:
    app = ROOT / "apps/web/app"
    brand = ROOT / "assets/brand"
    brand.mkdir(parents=True, exist_ok=True)
    (app / "icon.svg").write_text(icon_svg())
    render_mark(256, tile=True).save(app / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
    render_mark(180, tile=True, rounded=False).save(app / "apple-icon.png")
    render_mark(256, tile=True).save(brand / "mark.png")
    render_mark(512, tile=False).save(brand / "mark-coins.png")
    render_mark(512, tile=False, front=INK).save(brand / "mark-coins-light.png")
    print("icons written")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
