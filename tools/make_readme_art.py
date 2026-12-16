"""
README art for Ownd, drawn with Pillow from the product's own tokens and mark.

    var/venv/bin/python -m tools.make_readme_art            write every image
    var/venv/bin/python -m tools.make_readme_art --check    report what would change, write nothing

Writes assets/readme/hero-dark.png and hero-light.png (transparent outside a rounded card, one per colour scheme) and
pipeline.png, repository.png and tree.png (opaque white, used in both schemes: dense figures read better on white
than adapting, and a reader who follows a figure across a theme switch should not have to re-learn it).

Why it is built this way:
- Colours are imported (tools/brand.py reads apps/web/app/tokens.css); only the accent, gold, is the project's.
  Everything else is the fixed README palette, so the figures read as one set with other projects'.
- Gold is a light colour: on a near-white card it reaches well under 4.5:1. `readable_accent` holds its hue and
  moves value outward until it clears AA on the card AND the tinted band; raw gold is decorative only.
- Pillow's ImageDraw overwrites alpha, so every wash is pre-blended to an opaque hex with `blend`.
- One `flow()` pass is both the measurement and the drawing, so a panel can never be measured shorter than it draws.
- Gutters are widened to the widest rendered arrow label, and labels sit above the connector (no knockout box).
- Rendered at 2x and reduced with LANCZOS; heights are forced even so x and y scale alike.
- The hero is centred on ink (the mark's alpha bbox, the word's textbbox), not on boxes.
- Fonts are checked before anything is drawn: a substituted font would invalidate every measurement.
"""

from __future__ import annotations

import colorsys
import hashlib
import io
import sys
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from tools.brand import ACCENT, INK, ROOT

OUT = ROOT / "assets/readme"
MARK = ROOT / "assets/brand/mark.png"
FONTS = {
    "regular": ("/System/Library/Fonts/SFNS.ttf", "Regular"),
    "semibold": ("/System/Library/Fonts/SFNS.ttf", "Semibold"),
    "bold": ("/System/Library/Fonts/SFNS.ttf", "Bold"),
    "mono": ("/System/Library/Fonts/SFNSMono.ttf", "Regular"),
}
SCALE = 2
FIGURE_WIDTH = 960
RADIUS_CARD = 12


def px(value: float) -> int:
    return round(value * SCALE)


_font_cache: dict[tuple[str, int], ImageFont.FreeTypeFont] = {}


def font(kind: str, size: int) -> ImageFont.FreeTypeFont:
    key = (kind, size)
    if key not in _font_cache:
        path, instance = FONTS[kind]
        f = ImageFont.truetype(path, size * SCALE)
        f.set_variation_by_name(instance)
        _font_cache[key] = f
    return _font_cache[key]


# ---- colour -------------------------------------------------------------------------------------------------------


def parse_hex(colour: str) -> tuple[int, int, int]:
    text = colour.strip().lstrip("#")
    if len(text) != 6:
        raise ValueError(f"expected #RRGGBB, got {colour!r}")
    return tuple(int(text[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def relative_luminance(colour: str) -> float:
    def channel(value: int) -> float:
        c = value / 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = (channel(v) for v in parse_hex(colour))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_ratio(foreground: str, background: str) -> float:
    a, b = relative_luminance(foreground), relative_luminance(background)
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)


def meets_aa(foreground: str, background: str) -> bool:
    return contrast_ratio(foreground, background) >= 4.5


def blend(top: str, bottom: str, alpha: float) -> str:
    t, b = parse_hex(top), parse_hex(bottom)
    return "#%02X%02X%02X" % tuple(round(t[i] * alpha + b[i] * (1 - alpha)) for i in range(3))


def readable_accent(accent: str, *surfaces: str) -> str:
    """Nearest colour to `accent` (same hue and saturation) that clears AA on every surface given."""
    hue, saturation, value = colorsys.rgb_to_hsv(*[c / 255 for c in parse_hex(accent)])

    def at(v: float) -> str:
        return "#%02X%02X%02X" % tuple(round(c * 255) for c in colorsys.hsv_to_rgb(hue, saturation, v))

    if all(meets_aa(accent, s) for s in surfaces):
        return accent
    for step in range(1, 51):
        for direction in (-1, 1):
            v = value + direction * step * 0.02
            if 0.0 <= v <= 1.0 and all(meets_aa(at(v), s) for s in surfaces):
                return at(v)
    return accent


@dataclass(frozen=True)
class Palette:
    name: str
    page: str
    surface: str
    surface_alt: str
    border: str
    border_strong: str
    text: str
    text_secondary: str
    text_muted: str
    accent: str
    accent_text: str
    band: str
    rule: str


LIGHT_SURFACE = "#FAFAFB"
LIGHT_BAND = blend(ACCENT, LIGHT_SURFACE, 0.10)
LIGHT = Palette(
    name="light",
    page="#FFFFFF",
    surface=LIGHT_SURFACE,
    surface_alt="#F2F2F4",
    border="#DFDFE4",
    border_strong="#B9B9C2",
    text="#131316",
    text_secondary="#43434E",
    text_muted="#5F5F6B",
    accent=ACCENT,
    accent_text=readable_accent(ACCENT, LIGHT_SURFACE, LIGHT_BAND),
    band=LIGHT_BAND,
    rule="#E4E4E9",
)
# The dark hero (GitHub's dark mode only; the product itself is light): the mark's near-black with warm greys.
DARK_SURFACE = "#1F1C17"
DARK_BAND = blend(ACCENT, DARK_SURFACE, 0.10)
DARK = Palette(
    name="dark",
    page=INK,
    surface=DARK_SURFACE,
    surface_alt="#29251F",
    border="#29251F",
    border_strong="#36312A",
    text="#F6F1E7",
    text_secondary="#CBC2B4",
    text_muted="#A39A8C",
    accent=ACCENT,
    accent_text=readable_accent(ACCENT, DARK_SURFACE, DARK_BAND),
    band=DARK_BAND,
    rule="#29251F",
)


def audit(palette: Palette) -> list[str]:
    problems = []
    for surface_name, surface in (("card", palette.surface), ("band", palette.band)):
        for role in ("text", "text_secondary", "text_muted", "accent_text"):
            colour = getattr(palette, role)
            ratio = contrast_ratio(colour, surface)
            mark = "ok  " if ratio >= 4.5 else "FAIL"
            line = f"  {mark}  {palette.name:5} {role:15} {colour} on the {surface_name} {surface}  {ratio:5.2f}:1"
            print(line)
            if ratio < 4.5:
                problems.append(line.strip())
    return problems


# ---- text layout --------------------------------------------------------------------------------------------------


def line_height(f: ImageFont.FreeTypeFont) -> int:
    ascent, descent = f.getmetrics()
    return int((ascent + descent) * 1.32)


def wrap(text: str, f: ImageFont.FreeTypeFont, max_width: float, draw: ImageDraw.ImageDraw) -> list[str]:
    if not text:
        return []
    lines, words = [], text.split()
    current = words[0]
    for word in words[1:]:
        candidate = f"{current} {word}"
        if draw.textlength(candidate, font=f) <= max_width:
            current = candidate
        else:
            lines.append(current)
            current = word
    lines.append(current)
    return lines


_PROBE = ImageDraw.Draw(Image.new("RGB", (8, 8)))


# ---- panels -------------------------------------------------------------------------------------------------------


@dataclass
class Item:
    label: str
    note: str = ""
    mono: bool = False
    accent: bool = False


@dataclass
class Panel:
    title: str
    subtitle: str = ""
    items: list[Item] = field(default_factory=list)
    emphasis: bool = False
    x: int = 0
    y: int = 0
    width: int = 0
    height: int = 0


PAD = 30
PANEL_PAD = 15
ITEM_GAP = 10
PANEL_GAP = 14
MIN_GUTTER = 26
BULLET_COLUMN = 13


class Figure:
    def __init__(self, title: str, subtitle: str, columns: list[list[Panel]], arrows: list[tuple[str, str, str]], weights: list[float] | None = None):
        self.title, self.subtitle, self.columns, self.arrows = title, subtitle, columns, arrows
        self.weights = weights or [1.0] * len(columns)
        self.f_title = font("bold", 18)
        self.f_sub = font("regular", 9)
        self.f_arrow = font("regular", 8)

    def header_left(self) -> int:
        return px(PAD) + px(30) + px(12)

    def header_height(self) -> int:
        width = px(FIGURE_WIDTH) - self.header_left() - px(PAD)
        lines = max(1, len(wrap(self.subtitle, self.f_sub, width, _PROBE)))
        return px(PAD) + line_height(self.f_title) + lines * line_height(self.f_sub) + px(20)

    def gutter(self) -> int:
        needed = px(MIN_GUTTER)
        for _, _, label in self.arrows:
            if label:
                needed = max(needed, int(_PROBE.textlength(label, font=self.f_arrow)) + px(26))
        return needed

    def flow(self, panel: Panel, width: int) -> list[tuple[int, int, ImageFont.FreeTypeFont, str, str, bool]]:
        """Every line as (dx, dy, font, text, role, bullet), relative to the panel's padding. Measured and drawn."""
        inner = width - px(PANEL_PAD) * 2
        lines: list[tuple[int, int, ImageFont.FreeTypeFont, str, str, bool]] = []
        y = 0
        f = font("semibold", 12)
        for text in wrap(panel.title, f, inner, _PROBE):
            lines.append((0, y, f, text, "title", False))
            y += line_height(f)
        if panel.subtitle:
            f = font("regular", 9)
            for text in wrap(panel.subtitle, f, inner, _PROBE):
                lines.append((0, y, f, text, "subtitle", False))
                y += line_height(f)
        y += px(9)
        text_x = px(BULLET_COLUMN)
        for i, item in enumerate(panel.items):
            if i:
                y += px(ITEM_GAP)
            f = font("mono", 9) if item.mono else font("semibold", 10)
            role = "label-accent" if item.accent else "label"
            for j, text in enumerate(wrap(item.label, f, inner - text_x, _PROBE)):
                lines.append((text_x, y, f, text, role, j == 0))
                y += line_height(f)
            if item.note:
                f = font("regular", 9)
                for text in wrap(item.note, f, inner - text_x, _PROBE):
                    lines.append((text_x, y, f, text, "note", False))
                    y += line_height(f)
        return lines

    def measure(self, panel: Panel, width: int) -> int:
        _, last_y, last_font, *_ = self.flow(panel, width)[-1]
        return px(PANEL_PAD) + last_y + line_height(last_font) + px(PANEL_PAD)

    def layout(self) -> int:
        gutter = self.gutter()
        usable = px(FIGURE_WIDTH) - px(PAD) * 2 - gutter * (len(self.columns) - 1)
        total = sum(self.weights)
        x = px(PAD)
        tallest = 0
        for column, weight in zip(self.columns, self.weights):
            width = int(usable * weight / total)
            y = self.header_height()
            for panel in column:
                panel.x, panel.y, panel.width = x, y, width
                panel.height = self.measure(panel, width)
                y += panel.height + px(PANEL_GAP)
            tallest = max(tallest, y - px(PANEL_GAP))
            x += width + gutter
        height = tallest + px(PAD)
        return height + (height % SCALE)

    def render(self, palette: Palette) -> Image.Image:
        height = self.layout()
        image = Image.new("RGB", (px(FIGURE_WIDTH), height), palette.page)
        draw = ImageDraw.Draw(image)
        draw_header(image, draw, palette, self.title, self.subtitle, self.f_title, self.f_sub, self.header_left(), self.header_height())
        for column in self.columns:
            for panel in column:
                draw.rounded_rectangle(
                    (panel.x, panel.y, panel.x + panel.width, panel.y + panel.height),
                    radius=px(RADIUS_CARD),
                    fill=palette.surface,
                    outline=palette.accent if panel.emphasis else palette.border,
                    width=SCALE * (2 if panel.emphasis else 1),
                )
                colours = {
                    "title": palette.accent_text if panel.emphasis else palette.text,
                    "subtitle": palette.text_muted,
                    "label": palette.text,
                    "label-accent": palette.accent_text,
                    "note": palette.text_secondary,
                }
                ox, oy = panel.x + px(PANEL_PAD), panel.y + px(PANEL_PAD)
                for dx, dy, f, text, role, bullet in self.flow(panel, panel.width):
                    if bullet:
                        dot = oy + dy + line_height(f) // 2 - px(2)
                        draw.ellipse([ox + px(2), dot, ox + px(6), dot + px(4)], fill=palette.accent)
                    draw.text((ox + dx, oy + dy), text, font=f, fill=colours[role])
        lookup = {panel.title: panel for column in self.columns for panel in column}
        for source, target, label in self.arrows:
            a, b = lookup[source], lookup[target]
            y = a.y + a.height // 2
            x1, x2 = a.x + a.width, b.x
            draw.line([(x1 + px(4), y), (x2 - px(7), y)], fill=palette.border_strong, width=SCALE)
            draw.polygon([(x2 - px(7), y - px(4)), (x2 - px(1), y), (x2 - px(7), y + px(4))], fill=palette.border_strong)
            if label:
                width = int(draw.textlength(label, font=self.f_arrow))
                mid = (x1 + x2) // 2
                draw.text((mid - width // 2, y - line_height(self.f_arrow) - px(2)), label, font=self.f_arrow, fill=palette.text_muted)
        return image.resize((FIGURE_WIDTH, height // SCALE), Image.LANCZOS)


def draw_header(image, draw, palette, title, subtitle, f_title, f_sub, left, header_height) -> None:
    mark = Image.open(MARK).convert("RGBA").resize((px(30), px(30)), Image.LANCZOS)
    image.paste(mark, (px(PAD), px(PAD)), mark)
    draw.text((left, px(PAD) - px(2)), title, font=f_title, fill=palette.text)
    y = px(PAD) + line_height(f_title)
    for text in wrap(subtitle, f_sub, px(FIGURE_WIDTH) - left - px(PAD), draw):
        draw.text((left, y), text, font=f_sub, fill=palette.text_muted)
        y += line_height(f_sub)
    rule_y = header_height - px(11)
    draw.line([(px(PAD), rule_y), (px(FIGURE_WIDTH) - px(PAD), rule_y)], fill=palette.rule, width=SCALE)


# ---- the tree -----------------------------------------------------------------------------------------------------


@dataclass
class Row:
    depth: int
    name: str
    note: str
    band: bool = False

    @property
    def directory(self) -> bool:
        return self.name.endswith("/")


INDENT = 16
STUB = 8
NAME_GAP = 20
ROW_GAP = 6


class Tree:
    def __init__(self, title: str, subtitle: str, rows: list[Row]):
        self.title, self.subtitle, self.rows = title, subtitle, rows
        self.f_title, self.f_sub = font("bold", 18), font("regular", 9)
        self.f_name, self.f_note = font("mono", 9), font("regular", 9)

    def header_left(self) -> int:
        return px(PAD) + px(30) + px(12)

    def header_height(self) -> int:
        width = px(FIGURE_WIDTH) - self.header_left() - px(PAD)
        lines = max(1, len(wrap(self.subtitle, self.f_sub, width, _PROBE)))
        return px(PAD) + line_height(self.f_title) + lines * line_height(self.f_sub) + px(20)

    def name_column(self) -> int:
        return max(px(INDENT) * r.depth + int(_PROBE.textlength(r.name, font=self.f_name)) for r in self.rows) + px(NAME_GAP)

    def row_layout(self, card_x: int, card_width: int) -> list[tuple[int, int, list[str]]]:
        """(top, height, note lines) for each row."""
        note_width = card_width - px(PANEL_PAD) * 2 - self.name_column()
        out = []
        y = self.header_height() + px(PANEL_PAD)
        for row in self.rows:
            notes = wrap(row.note, self.f_note, note_width, _PROBE) or [""]
            h = max(line_height(self.f_name), len(notes) * line_height(self.f_note))
            out.append((y, h, notes))
            y += h + px(ROW_GAP)
        return out

    def continues(self, index: int, depth: int) -> bool:
        for row in self.rows[index + 1 :]:
            if row.depth < depth:
                return False
            if row.depth == depth:
                return True
        return False

    def render(self, palette: Palette) -> Image.Image:
        card_x, card_width = px(PAD), px(FIGURE_WIDTH) - px(PAD) * 2
        rows = self.row_layout(card_x, card_width)
        last_top, last_h, _ = rows[-1]
        card_y = self.header_height()
        card_bottom = last_top + last_h + px(PANEL_PAD)
        height = card_bottom + px(PAD)
        height += height % SCALE
        image = Image.new("RGB", (px(FIGURE_WIDTH), height), palette.page)
        draw = ImageDraw.Draw(image)
        draw_header(image, draw, palette, self.title, self.subtitle, self.f_title, self.f_sub, self.header_left(), self.header_height())
        draw.rounded_rectangle((card_x, card_y, card_x + card_width, card_bottom), radius=px(RADIUS_CARD), fill=palette.surface, outline=palette.border, width=SCALE)
        text_x = card_x + px(PANEL_PAD)
        # Bands first, contiguous rows sharing one.
        i = 0
        while i < len(self.rows):
            if not self.rows[i].band:
                i += 1
                continue
            j = i
            while j + 1 < len(self.rows) and self.rows[j + 1].band:
                j += 1
            top = rows[i][0] - px(ROW_GAP) // 2
            bottom = rows[j][0] + rows[j][1] + px(ROW_GAP) // 2
            draw.rounded_rectangle((card_x + px(6), top, card_x + card_width - px(6), bottom), radius=px(6), fill=palette.band)
            i = j + 1
        column = text_x + self.name_column()
        for index, (row, (top, h, notes)) in enumerate(zip(self.rows, rows)):
            mid = top + line_height(self.f_name) // 2
            name_x = text_x + px(INDENT) * row.depth
            if row.depth:
                x = text_x + px(INDENT) * (row.depth - 1) + px(4)
                parent = self.rows[index - 1].depth == row.depth - 1
                start = rows[index - 1][0] + line_height(self.f_name) - px(3) if parent else top - px(ROW_GAP)
                draw.line([(x, start), (x, mid)], fill=palette.border_strong, width=SCALE)
                draw.line([(x, mid), (x + px(STUB), mid)], fill=palette.border_strong, width=SCALE)
                name_x = x + px(STUB) + px(4)
            # An ancestor level with siblings still to come passes straight through this row; this row's own level
            # continues below its elbow when it has a later sibling.
            for depth in range(1, row.depth + 1):
                if not self.continues(index, depth):
                    continue
                x = text_x + px(INDENT) * (depth - 1) + px(4)
                draw.line([(x, mid if depth == row.depth else top - px(ROW_GAP)), (x, top + h)], fill=palette.border_strong, width=SCALE)
            draw.text((name_x, top), row.name, font=self.f_name, fill=palette.accent_text if row.directory else palette.text)
            for k, text in enumerate(notes):
                draw.text((column, top + k * line_height(self.f_note)), text, font=self.f_note, fill=palette.text_secondary)
        return image.resize((FIGURE_WIDTH, height // SCALE), Image.LANCZOS)


# ---- the hero -----------------------------------------------------------------------------------------------------


def hero(palette: Palette) -> Image.Image:
    width, height = px(FIGURE_WIDTH), px(232)
    inset = px(1)
    card = (inset, inset, width - inset - 1, height - inset - 1)
    gradient = Image.new("RGB", (width, height))
    fill = ImageDraw.Draw(gradient)
    top, bottom = parse_hex(palette.surface), parse_hex(palette.page)
    for row in range(height):
        t = row / max(1, height - 1)
        fill.line([(0, row), (width, row)], fill=tuple(int(top[c] + (bottom[c] - top[c]) * t) for c in range(3)))
    mask = Image.new("L", (width, height), 0)
    ImageDraw.Draw(mask).rounded_rectangle(card, radius=px(22), fill=255)
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    image.paste(gradient, (0, 0), mask)
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle(card, radius=px(22), outline=palette.border_strong, width=SCALE)

    mark_size = px(112)
    source = Image.open(MARK).convert("RGBA")
    mark = source.resize((mark_size, mark_size), Image.LANCZOS)
    art = source.getchannel("A").getbbox()
    k = mark_size / source.height
    art_left, art_top = round(art[0] * k), round(art[1] * k)
    art_w, art_h = round((art[2] - art[0]) * k), round((art[3] - art[1]) * k)

    word = "ownd"
    f_word = font("bold", 60)
    f_tag = font("regular", 14)
    tag = "Play first. Own it as you play. Never more than the price."
    word_box = draw.textbbox((0, 0), word, font=f_word)
    tag_box = draw.textbbox((0, 0), tag, font=f_tag)
    gap, tag_gap, rule_gap, rule_h, rule_w = px(22), px(18), px(20), px(3), px(46)
    block_h = art_h + tag_gap + (tag_box[3] - tag_box[1]) + rule_gap + rule_h
    art_y = (height - block_h) // 2
    block_w = art_w + gap + (word_box[2] - word_box[0])
    art_x = (width - block_w) // 2
    image.paste(mark, (art_x - art_left, art_y - art_top), mark)
    draw.text(
        (art_x + art_w + gap - word_box[0], art_y + art_h // 2 - (word_box[1] + word_box[3]) // 2),
        word,
        font=f_word,
        fill=palette.text,
    )
    tag_y = art_y + art_h + tag_gap
    draw.text(((width - (tag_box[2] - tag_box[0])) // 2 - tag_box[0], tag_y - tag_box[1]), tag, font=f_tag, fill=palette.text_muted)
    rule_y = tag_y + (tag_box[3] - tag_box[1]) + rule_gap
    draw.rounded_rectangle(((width - rule_w) // 2, rule_y, (width + rule_w) // 2, rule_y + rule_h), radius=px(2), fill=palette.accent)
    return image.resize((FIGURE_WIDTH, height // SCALE), Image.LANCZOS)


# ---- content ------------------------------------------------------------------------------------------------------


def pipeline() -> Figure:
    play = Panel(
        "In the player's browser",
        "Its own Fiber node, its own keys",
        [
            Item("10 free minutes", "While they run, the page starts a Fiber node and opens a one-way channel to Ownd's hub."),
            Item("A passkey at minute 10", "Wraps the keys; an encrypted backup is stored so a cleared browser can restore them."),
            Item("Pays one minute ahead", "Only while the game is visible and played; stops at the budget the player set."),
        ],
    )
    never = Panel(
        "What Ownd never does",
        "",
        [
            Item("Charge past the price", "Ownership is reached at the price, then minutes stop."),
            Item("Hold a player's keys", "Keys live in the browser, wrapped by the passkey."),
        ],
    )
    pay = Panel(
        "One paid minute",
        "Real Fiber payment, one per (player, game, minute)",
        [
            Item("Invoice on the developer's node", "For 90% of the minute, with allow_trampoline_routing."),
            Item("Paid through the hub", "The hub keeps a 111111 ppm forwarding fee: 10% of the minute."),
            Item("p50 227 ms, p95 288 ms", "35 paid minutes, testnet journey; the same path ran with real CKB on mainnet.", accent=True),
        ],
        emphasis=True,
    )
    tower = Panel(
        "If a channel is lost",
        "A cleared browser, a force close",
        [
            Item("The watchtower stays current", "Each channel's settlement key and every balance update; a minute is paid only while that link is up."),
            Item("Restore, then bring it back", "The passkey restores the wallet; on its signature the hub closes the lost channel."),
            Item("Claim, then forward", "After the safety delay the watchtower claims the share; the API sends it to the player's address."),
        ],
    )
    own = Panel(
        "Ownership",
        "Progress is % owned, never a ticking counter",
        [
            Item("At the price, a licence", "The player's own key mints a Spore cell: about 270 bytes, 434 CKB deposit."),
            Item("verify-chain.ts", "11 checks: committed, Spore V2 code hash, owner, Ownd's licence signature.", mono=False, accent=True),
            Item("Developer paid every minute", "Not at the end, and not by Ownd."),
        ],
    )
    return Figure(
        "How playing becomes owning",
        "A player plays first; after ten free minutes the page pays one minute at a time, through Fiber, until the game is theirs.",
        [[play, never], [pay, tower], [own]],
        [("In the player's browser", "One paid minute", "each minute"), ("One paid minute", "Ownership", "at the price")],
    )


def repository() -> Figure:
    web = Panel(
        "apps/web",
        "Next.js 16 player app and developer portal",
        [
            Item("lib/play/controller.ts", "The client half of the minute engine: meter, pay, receipt.", mono=True),
            Item("components/wallet", "Balances, withdraw, and bringing back a channel a cleared browser lost.", mono=True),
            Item("/play/diagnostics", "A phone checks itself and reports a short code.", mono=True),
        ],
    )
    api = Panel(
        "apps/api",
        "Fastify, one process, business state only",
        [
            Item("services/minutes.ts", "One invoice per (player, game, minute); fallback to the hub if a developer node is down.", mono=True),
            Item("services/channels.ts", "Accepts only registered players' channels of the rules size.", mono=True),
            Item("services/recovery.ts", "Closes a lost channel only on the wallet's own signature, and only if the watchtower can claim it.", mono=True, accent=True),
            Item("services/settlements.ts", "Forwards watchtower claims to the player whose node held the channel.", mono=True),
        ],
        emphasis=True,
    )
    core = Panel(
        "packages",
        "Shared, framework free",
        [
            Item("wallet", "fiber-js node in the page, passkey-wrapped keys, stall watchdog after 3 s.", mono=True, accent=True),
            Item("core/pricing.ts", "bigint shannons; never more than the price.", mono=True),
            Item("core/network.ts", "Testnet and mainnet: chains and rules kept apart.", mono=True),
            Item("chain", "CCC over HTTP; the on-chain licence checks.", mono=True),
            Item("play-token", "Ed25519, 20 s tokens for a game's own server.", mono=True),
        ],
    )
    side = Panel(
        "apps/gamehost and apps/mcp",
        "",
        [
            Item("gamehost", "Each game on its own origin, sandboxed, postMessage only.", mono=True),
            Item("mcp", "Read-only MCP server for agents; never moves money.", mono=True),
        ],
    )
    return Figure(
        "What lives in the repository",
        "A pnpm workspace: the player's browser, a small API beside three Fiber nodes, and packages both share.",
        [[web, side], [api], [core]],
        [],
    )


def tree() -> Tree:
    return Tree(
        "The files that matter",
        "Banded: the money path, from the page's wallet to the developer's node and back to a player after a force close.",
        [
            Row(0, "ownd/", "pnpm workspace; TypeScript 6, Node 22"),
            Row(1, "apps/", ""),
            Row(2, "web/", "landing, library, game page, play page, wallet, developer portal"),
            Row(2, "api/", "Fastify API and jobs; PGlite; one process"),
            Row(3, "src/services/minutes.ts", "one invoice per minute, paid and arrived", band=True),
            Row(3, "src/services/recovery.ts", "a lost channel closed on the wallet's signature", band=True),
            Row(3, "src/services/settlements.ts", "watchtower claims forwarded to the player", band=True),
            Row(3, "src/routes/watchtower.ts", "the page's watchtower relay, bound per channel owner", band=True),
            Row(2, "gamehost/", "<slug>.GAMES_DOMAIN, pause shim injected, sandboxed iframe"),
            Row(2, "mcp/", "read-only MCP server (stdio and Streamable HTTP)"),
            Row(1, "packages/", ""),
            Row(2, "wallet/src/fiber-wallet.ts", "in-page node: channel, pay, cash out, restore with passkey, watchtower link", band=True),
            Row(2, "core/src/pricing.ts", "minute price, 10% hub fee, owned at the price", band=True),
            Row(2, "core/src/licence.ts", "compact self-verifying licence (~270 bytes)"),
            Row(2, "chain/", "CCC over HTTP and the on-chain licence checks"),
            Row(2, "play-token/", "dependency-free Ed25519 verifier for game servers"),
            Row(1, "ops/src/", "local nodes, live drills and harnesses"),
            Row(2, "harness/e2e-deposit.ts", "real browser, real nodes: deposit to licence to withdraw"),
            Row(2, "verify-chain.ts", "anyone can check a licence on chain"),
            Row(1, "infra/gcp/", "one VM: fnn nodes, API, game host, MCP, Caddy"),
            Row(1, "docs/", "mainnet.md, evidence.md, testing.md, multiplayer.md"),
        ],
    )


# ---- main ---------------------------------------------------------------------------------------------------------


def encode(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def main() -> int:
    check = "--check" in sys.argv
    if not MARK.is_file():
        print(f"ERROR: {MARK} is missing. Run `var/venv/bin/python -m tools.make_icons` first.")
        return 2
    for kind, (path, _) in FONTS.items():
        if not Path(path).is_file():
            print(f"ERROR: the {kind} font is missing at {path}.")
            return 2
    problems = audit(DARK) + audit(LIGHT)
    if problems:
        print("Contrast below AA; nothing written:")
        for p in problems:
            print("  " + p)
        return 1
    images = {
        "hero-dark.png": hero(DARK),
        "hero-light.png": hero(LIGHT),
        "pipeline.png": pipeline().render(LIGHT),
        "repository.png": repository().render(LIGHT),
        "tree.png": tree().render(LIGHT),
    }
    OUT.mkdir(parents=True, exist_ok=True)
    for name, image in images.items():
        data = encode(image)
        path = OUT / name
        old = path.read_bytes() if path.is_file() else b""
        same = hashlib.sha256(old).digest() == hashlib.sha256(data).digest()
        print(f"  {'same   ' if same else 'changed'}  {name}  {image.width}x{image.height}")
        if not check and not same:
            path.write_bytes(data)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
