#!/usr/bin/env python3
"""
Generates Telegram bot logo concepts for Uptime Detective.

Outputs (in this directory):
  logo-a-pulse-lens.png     1024, 512, 256, 128, 64
  logo-b-shield-pulse.png   same sizes
  logo-c-minimal-light.png  same sizes
  logo-a.svg / logo-b.svg / logo-c.svg   editable vector sources
  preview-sheet.png          contact sheet on dark + light backgrounds

Uses Pillow only (no external renderer, no AI image model).
Run:  python3 generate_logos.py
"""
import math
import os

from PIL import Image, ImageDraw, ImageFont

OUT = os.path.dirname(os.path.abspath(__file__))
BASE = 1024
SS = 2  # supersampling factor for clean anti-aliased edges

# Brand palette (client/tailwind.config.js primary + status colors)
NAVY_DARK = (10, 16, 31, 255)
NAVY = (15, 23, 42, 255)
NAVY_LIGHT = (20, 39, 87, 255)
LENS_FILL = (18, 30, 51, 255)
BLUE = (51, 141, 255, 255)        # primary-500
BLUE_DEEP = (27, 109, 245, 255)   # primary-600
BLUE_DARK = (20, 70, 182, 255)    # primary-800
EMERALD = (52, 211, 153, 255)
EMERALD_DEEP = (16, 185, 129, 255)
WHITE = (255, 255, 255, 255)
LIGHT_BG = (238, 247, 255, 255)   # primary-50
LIGHT_BG_2 = (217, 237, 255, 255)
INK = (20, 39, 87, 255)

FONT_BOLD = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #

def lerp(c1, c2, t):
    return tuple(round(c1[i] + (c2[i] - c1[i]) * t) for i in range(4))


def vertical_gradient(size, top, bottom):
    img = Image.new("RGBA", size)
    draw = ImageDraw.Draw(img)
    width, height = size
    for y in range(height):
        draw.line([(0, y), (width, y)], fill=lerp(top, bottom, y / (height - 1)))
    return img


def rounded_background(size, radius_ratio, top, bottom):
    gradient = vertical_gradient(size, top, bottom)
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size[0] - 1, size[1] - 1], radius=int(size[0] * radius_ratio), fill=255
    )
    out = Image.new("RGBA", size, (0, 0, 0, 0))
    out.paste(gradient, (0, 0), mask)
    return out


def rounded_line(draw, p1, p2, color, width):
    draw.line([p1, p2], fill=color, width=width)
    r = width // 2
    for x, y in (p1, p2):
        draw.ellipse([x - r, y - r, x + r, y + r], fill=color)


def rounded_polyline(draw, points, color, width):
    draw.line(points, fill=color, width=width, joint="curve")
    r = width // 2
    for x, y in (points[0], points[-1]):
        draw.ellipse([x - r, y - r, x + r, y + r], fill=color)


def pulse_points(cx, cy, scale=1.0):
    """ECG-ish heartbeat line, relative points scaled around (cx, cy)."""
    rel = [(-200, 10), (-100, 10), (-50, -92), (0, 96), (50, 10), (200, 10)]
    return [(cx + x * scale, cy + y * scale) for x, y in rel]


def shield_points(cx, top, width, height, steps=48):
    """Closed shield outline (flat top, curved lower sides meeting at a point)."""
    left, right = cx - width / 2, cx + width / 2
    shoulder_y = top + height * 0.55
    control_y = top + height * 0.88
    bottom_y = top + height

    def curve(x_side, t):
        x = (1 - t) ** 2 * x_side + 2 * (1 - t) * t * x_side + t * t * cx
        y = (1 - t) ** 2 * shoulder_y + 2 * (1 - t) * t * control_y + t * t * bottom_y
        return x, y

    pts = [(left, top), (right, top), (right, shoulder_y)]
    pts += [curve(right, i / steps) for i in range(1, steps + 1)]
    pts += [curve(left, i / steps) for i in range(steps - 1, -1, -1)]
    return pts


def scale_points(points, center, factor):
    cx, cy = center
    return [(cx + (x - cx) * factor, cy + (y - cy) * factor) for x, y in points]


def save_sizes(image, name):
    for size in (1024, 512, 256, 128, 64):
        path = os.path.join(OUT, f"{name}-{size}.png")
        image.resize((size, size), Image.LANCZOS).save(path)
        print("wrote", path)


# --------------------------------------------------------------------------- #
# Concept A — Pulse Lens (recommended)
# --------------------------------------------------------------------------- #

def draw_pulse_lens(*, light=False):
    s = SS
    size = BASE * s

    if light:
        img = rounded_background((size, size), 0.225, LIGHT_BG, LIGHT_BG_2)
        ring_color, handle_color = BLUE_DEEP, BLUE_DEEP
        lens_color = WHITE
        pulse_color = EMERALD_DEEP
        highlight = (255, 255, 255, 150)
    else:
        img = rounded_background((size, size), 0.225, NAVY_DARK, NAVY_LIGHT)
        ring_color, handle_color = BLUE, BLUE_DEEP
        lens_color = LENS_FILL
        pulse_color = EMERALD
        highlight = (255, 255, 255, 26)

    cx = cy = 440 * s
    r = 290 * s
    ring_w = 62 * s
    lens_r = r - ring_w // 2 - 10 * s

    # Handle first, so the ring overlaps its junction cleanly.
    # Length is tuned so the rounded tip stays inside Telegram's circular crop
    # (circle radius 512 in 1024 coordinates).
    offset = r * math.cos(math.radians(45))
    start = (cx + offset, cy + offset)
    end = (cx + offset + 195 * s, cy + offset + 195 * s)
    rounded_line(ImageDraw.Draw(img), start, end, handle_color, 80 * s)

    overlay = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)

    # Lens glass fill + ring.
    d.ellipse([cx - lens_r, cy - lens_r, cx + lens_r, cy + lens_r], fill=lens_color)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=ring_color, width=ring_w)

    # Heartbeat inside the lens.
    rounded_polyline(d, pulse_points(440 * s, 440 * s), pulse_color, 46 * s)

    # Soft top-left highlight on the ring.
    d.arc(
        [cx - r, cy - r, cx + r, cy + r],
        start=185,
        end=250,
        fill=highlight,
        width=16 * s,
    )

    final = Image.alpha_composite(img, overlay)
    return final.resize((BASE, BASE), Image.LANCZOS)


# --------------------------------------------------------------------------- #
# Concept B — Shield Pulse
# --------------------------------------------------------------------------- #

def draw_shield_pulse():
    s = SS
    size = BASE * s
    img = rounded_background((size, size), 0.225, NAVY_DARK, NAVY_LIGHT)
    overlay = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)

    cx = 512 * s
    top = 170 * s
    width = 560 * s
    height = 690 * s
    center = (cx, top + height * 0.45)

    outer = shield_points(cx, top, width, height)
    inner = scale_points(outer, center, 0.78)

    # Glow under shield.
    d.ellipse(
        [cx - 330 * s, top + 40 * s, cx + 330 * s, top + height + 120 * s],
        fill=(27, 109, 245, 28),
    )

    d.polygon(outer, fill=BLUE_DEEP)
    d.polygon(inner, fill=LENS_FILL)

    pulse_cy = top + height * 0.42
    rounded_polyline(
        d,
        pulse_points(cx, pulse_cy, scale=0.62),
        EMERALD,
        44 * s,
    )

    # Small status dot at the shield point (mint accent).
    dot_y = top + height * 0.70
    d.ellipse(
        [cx - 26 * s, dot_y - 26 * s, cx + 26 * s, dot_y + 26 * s],
        fill=EMERALD,
    )

    final = Image.alpha_composite(img, overlay)
    return final.resize((BASE, BASE), Image.LANCZOS)


# --------------------------------------------------------------------------- #
# SVG sources (same geometry, 1024 viewBox)
# --------------------------------------------------------------------------- #

def save_svg_a():
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0a101f"/>
      <stop offset="1" stop-color="#142757"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" rx="230" fill="url(#bg)"/>
  <line x1="645" y1="645" x2="840" y2="840" stroke="#1b6df5" stroke-width="80" stroke-linecap="round"/>
  <circle cx="440" cy="440" r="249" fill="#121e33"/>
  <circle cx="440" cy="440" r="290" fill="none" stroke="#338dff" stroke-width="62"/>
  <polyline points="240,450 340,450 390,348 440,536 490,450 640,450"
            fill="none" stroke="#34d399" stroke-width="46"
            stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M 231 476 A 290 290 0 0 1 341 208" fill="none" stroke="#ffffff" stroke-opacity="0.22" stroke-width="16" stroke-linecap="round"/>
</svg>
"""
    open(os.path.join(OUT, "logo-a-pulse-lens.svg"), "w").write(svg)


def save_svg_b():
    pts = shield_points(512, 170, 560, 690)
    outer = " ".join(f"{x:.1f},{y:.1f}" for x, y in pts)
    inner_pts = scale_points(pts, (512, 170 + 690 * 0.45), 0.78)
    inner = " ".join(f"{x:.1f},{y:.1f}" for x, y in inner_pts)
    pulse = " ".join(
        f"{x:.1f},{y:.1f}" for x, y in pulse_points(512, 170 + 690 * 0.42, 0.62)
    )
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0a101f"/>
      <stop offset="1" stop-color="#142757"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" rx="230" fill="url(#bg)"/>
  <polygon points="{outer}" fill="#1b6df5"/>
  <polygon points="{inner}" fill="#121e33"/>
  <polyline points="{pulse}" fill="none" stroke="#34d399" stroke-width="44"
            stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="512" cy="653" r="26" fill="#34d399"/>
</svg>
"""
    open(os.path.join(OUT, "logo-b-shield-pulse.svg"), "w").write(svg)


def save_svg_c():
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#eef7ff"/>
      <stop offset="1" stop-color="#d9edff"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" rx="230" fill="url(#bg)"/>
  <line x1="645" y1="645" x2="840" y2="840" stroke="#1b6df5" stroke-width="80" stroke-linecap="round"/>
  <circle cx="440" cy="440" r="249" fill="#ffffff"/>
  <circle cx="440" cy="440" r="290" fill="none" stroke="#1b6df5" stroke-width="62"/>
  <polyline points="240,450 340,450 390,348 440,536 490,450 640,450"
            fill="none" stroke="#10b981" stroke-width="46"
            stroke-linecap="round" stroke-linejoin="round"/>
</svg>
"""
    open(os.path.join(OUT, "logo-c-minimal-light.svg"), "w").write(svg)


# --------------------------------------------------------------------------- #
# Preview sheet
# --------------------------------------------------------------------------- #

def preview_sheet(concepts):
    width, height = 1740, 1190
    sheet = Image.new("RGBA", (width, height), (11, 18, 32, 255))
    d = ImageDraw.Draw(sheet)
    title_font = ImageFont.truetype(FONT_BOLD, 46)
    label_font = ImageFont.truetype(FONT_BOLD, 26)
    small_font = ImageFont.truetype(FONT_BOLD, 20)

    d.text((80, 52), "Uptime Detective — Telegram bot logo concepts", font=title_font, fill=WHITE)
    d.text((80, 116), "512 px on dark (Telegram chats are usually dark or themed)", font=small_font, fill=(148, 163, 184, 255))

    names = ["A · Pulse Lens (recommended)", "B · Shield Pulse", "C · Minimal Light"]
    xs = [80, 620, 1160]
    for (slug, img), name, x in zip(concepts, names, xs):
        sheet.alpha_composite(img.resize((480, 480), Image.LANCZOS), (x, 170))
        d.text((x, 670), name, font=label_font, fill=WHITE)

    # Light strip for small-size legibility.
    d.rounded_rectangle([80, 730, 1660, 1120], radius=28, fill=(241, 245, 249, 255))
    d.text((116, 758), "Small sizes on a light background (bot list / message avatars)", font=small_font, fill=(71, 85, 105, 255))
    for idx, ((slug, img), name) in enumerate(zip(concepts, names)):
        x = 130 + idx * 520
        sheet.alpha_composite(img.resize((128, 128), Image.LANCZOS).convert("RGBA"), (x, 800))
        sheet.alpha_composite(img.resize((64, 64), Image.LANCZOS).convert("RGBA"), (x + 160, 832))
        sheet.alpha_composite(img.resize((48, 48), Image.LANCZOS).convert("RGBA"), (x + 250, 840))
        d.text((x, 960), ["A", "B", "C"][idx] + "  (128 · 64 · 48 px)", font=small_font, fill=(30, 41, 59, 255))

    path = os.path.join(OUT, "preview-sheet.png")
    sheet.convert("RGB").save(path)
    print("wrote", path)


# --------------------------------------------------------------------------- #

def circle_preview(concepts):
    """Show the icons exactly as Telegram displays them: circular crop."""
    width, height = 1500, 780
    sheet = Image.new("RGBA", (width, height), (11, 18, 32, 255))
    d = ImageDraw.Draw(sheet)
    title_font = ImageFont.truetype(FONT_BOLD, 40)
    label_font = ImageFont.truetype(FONT_BOLD, 24)
    small_font = ImageFont.truetype(FONT_BOLD, 20)

    d.text((70, 42), "Telegram circular crop preview", font=title_font, fill=WHITE)
    d.text(
        (70, 100),
        "Bot avatars are cropped to a circle — checking 512 px and small sizes.",
        font=small_font,
        fill=(148, 163, 184, 255),
    )

    names = ["A · Pulse Lens", "B · Shield Pulse", "C · Minimal Light"]
    for idx, ((slug, img), name) in enumerate(zip(concepts, names)):
        x = 70 + idx * 480
        big = img.resize((400, 400), Image.LANCZOS)
        mask = Image.new("L", (400, 400), 0)
        ImageDraw.Draw(mask).ellipse([0, 0, 399, 399], fill=255)
        sheet.paste(big, (x, 150), mask)
        d.text((x, 570), name, font=label_font, fill=WHITE)

        # Small circular avatars on a light strip.
        light_y = 640
        d.rounded_rectangle([x - 10, light_y - 14, x + 220, light_y + 100], radius=18, fill=(241, 245, 249, 255))
        for size, dx in ((64, 10), (48, 90), (40, 152)):
            small = img.resize((size, size), Image.LANCZOS)
            small_mask = Image.new("L", (size, size), 0)
            ImageDraw.Draw(small_mask).ellipse([0, 0, size - 1, size - 1], fill=255)
            sheet.paste(small, (x + dx, light_y), small_mask)

    path = os.path.join(OUT, "preview-circle-crop.png")
    sheet.convert("RGB").save(path)
    print("wrote", path)


# --------------------------------------------------------------------------- #

def main():
    a = draw_pulse_lens()
    b = draw_shield_pulse()
    c = draw_pulse_lens(light=True)

    save_sizes(a, "logo-a-pulse-lens")
    save_sizes(b, "logo-b-shield-pulse")
    save_sizes(c, "logo-c-minimal-light")

    save_svg_a()
    save_svg_b()
    save_svg_c()
    print("wrote SVG sources")

    concepts = [("a", a), ("b", b), ("c", c)]
    preview_sheet(concepts)
    circle_preview(concepts)


if __name__ == "__main__":
    main()
