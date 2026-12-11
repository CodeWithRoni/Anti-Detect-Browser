#!/usr/bin/env python3
"""RETIRED — DO NOT RUN to regenerate brand assets.
This script generated the OLD brand's "M" logo. The AntiDetect Browser
logo/icon are now the supplied PNGs in brand/ (antidetect-browser-logo.png
and antidetect-browser-icon-*.png). Kept for reference only; the colour
constants below were re-mapped to the new palette.
"""
"""AntiDetect Browser logo generator.

Concept: a teal->violet gradient squircle (the browser/product tile) holding
a bold geometric white "M" monogram. An orbit ring tilted behind the M with
two identity nodes on it stands for multiple isolated profiles orbiting one
workspace. Geometry is defined once in a 512x512 space and emitted as SVG
(vector source) and rasterised with PIL at 4x supersampling (no SVG
rasteriser is available on this machine), so PNG/ICO match the SVG.
"""
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
SS = 4  # supersampling factor
TEAL = (14, 218, 198)      # #1075E9
MID = (15, 166, 218)       # #0FA6DA cyan-teal
MID2 = (16, 117, 233)     # #0EDAC6
VIOLET = (14, 218, 198)   # #0EDAC6
INK = (7, 13, 39)        # wordmark
MUTED = (107, 122, 144)

# --- geometry (512 space) -------------------------------------------------
TILE = (16, 16, 496, 496)
TILE_R = 110
M_POLY = [(143, 345), (143, 167), (205, 167), (256, 240), (307, 167),
          (369, 167), (369, 345), (307, 345), (307, 234), (256, 300),
          (205, 234), (205, 345)]
ORBIT = dict(cx=256, cy=256, rx=196, ry=84, angle=-20, width=13)
NODES = [(205, 23, TEAL), (25, 23, VIOLET)]  # (param deg, radius, core colour)


def orbit_point(deg):
    t = math.radians(deg)
    x, y = ORBIT['rx'] * math.cos(t), ORBIT['ry'] * math.sin(t)
    a = math.radians(ORBIT['angle'])
    return (ORBIT['cx'] + x * math.cos(a) - y * math.sin(a),
            ORBIT['cy'] + x * math.sin(a) + y * math.cos(a))


# --- SVG ------------------------------------------------------------------
def icon_group():
    pts = ' '.join(f'{x},{y}' for x, y in M_POLY)
    nodes = ''
    for deg, r, core in NODES:
        cx, cy = orbit_point(deg)
        nodes += (f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r}" fill="#ffffff"/>'
                  f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r * 0.45:.1f}" '
                  f'fill="rgb{core}"/>')
    return f'''<defs>
    <linearGradient id="antidetect-g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1075E9"/>
      <stop offset="0.38" stop-color="#0FA6DA"/>
      <stop offset="0.72" stop-color="#0EDAC6"/>
      <stop offset="1" stop-color="#0EDAC6"/>
    </linearGradient>
    <clipPath id="antidetect-tile"><rect x="{TILE[0]}" y="{TILE[1]}" width="480" height="480" rx="{TILE_R}"/></clipPath>
  </defs>
  <rect x="{TILE[0]}" y="{TILE[1]}" width="480" height="480" rx="{TILE_R}" fill="url(#antidetect-g)"/>
  <g clip-path="url(#antidetect-tile)">
    <ellipse cx="150" cy="70" rx="300" ry="170" fill="#ffffff" opacity="0.14"/>
    <ellipse cx="{ORBIT['cx']}" cy="{ORBIT['cy']}" rx="{ORBIT['rx']}" ry="{ORBIT['ry']}"
      fill="none" stroke="#ffffff" stroke-opacity="0.55" stroke-width="{ORBIT['width']}"
      transform="rotate({ORBIT['angle']} {ORBIT['cx']} {ORBIT['cy']})"/>
    {nodes}
    <polygon points="{pts}" fill="#ffffff"/>
  </g>'''


def write_svgs():
    icon = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" '
            f'width="512" height="512">\n  {icon_group()}\n</svg>\n')
    with open(os.path.join(HERE, 'antidetect-logo.svg'), 'w') as f:
        f.write(icon)
    full = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 360" width="1240" height="360">
  <g transform="translate(20 20) scale(0.625)">
  {icon_group()}
  </g>
  <text x="392" y="196" font-family="Inter, 'Segoe UI', Roboto, 'Noto Sans', sans-serif"
        font-size="152" font-weight="700" letter-spacing="-2" fill="#16213A">AntiDetect Browser</text>
  <text x="398" y="272" font-family="Inter, 'Segoe UI', Roboto, 'Noto Sans', sans-serif"
        font-size="41" font-weight="600" letter-spacing="11" fill="#6B7A90">ANTI DETECT BROWSER</text>
</svg>
'''
    with open(os.path.join(HERE, 'antidetect-logo-full.svg'), 'w') as f:
        f.write(full)


# --- raster ---------------------------------------------------------------
def gradient(size):
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    t = ((xx + yy) / (2 * (size - 1))).ravel()
    stops = [(0.0, TEAL), (0.38, MID), (0.72, MID2), (1.0, VIOLET)]
    xs = [p[0] for p in stops]
    out = np.stack([np.interp(t, xs, [p[1][c] for p in stops])
                    for c in range(3)], axis=1).reshape(size, size, 3)
    return Image.fromarray(out.astype(np.uint8), 'RGB').convert('RGBA')


def render_icon(px=512):
    """Render the icon at px*SS then downscale to px."""
    s = px * SS
    k = s / 512.0
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    tile_mask = Image.new('L', (s, s), 0)
    ImageDraw.Draw(tile_mask).rounded_rectangle(
        [c * k for c in TILE], radius=TILE_R * k, fill=255)
    img.paste(gradient(s), (0, 0), tile_mask)

    overlay = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    # soft top-left highlight
    hl = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(hl).ellipse(
        [(-150) * k, (-100) * k, 450 * k, 240 * k], fill=(255, 255, 255, 26))
    overlay.alpha_composite(hl.filter(ImageFilter.GaussianBlur(30 * k)))
    # orbit ring (drawn flat, then rotated about centre)
    ring = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    rd = ImageDraw.Draw(ring)
    rd.ellipse([(ORBIT['cx'] - ORBIT['rx']) * k, (ORBIT['cy'] - ORBIT['ry']) * k,
                (ORBIT['cx'] + ORBIT['rx']) * k, (ORBIT['cy'] + ORBIT['ry']) * k],
               outline=(255, 255, 255, 140), width=int(ORBIT['width'] * k))
    overlay.alpha_composite(ring.rotate(-ORBIT['angle'], resample=Image.BICUBIC,
                                        center=(s / 2, s / 2)))
    # identity nodes
    for deg, r, core in NODES:
        cx, cy = orbit_point(deg)
        d.ellipse([(cx - r) * k, (cy - r) * k, (cx + r) * k, (cy + r) * k],
                  fill=(255, 255, 255, 255))
        cr = r * 0.45
        d.ellipse([(cx - cr) * k, (cy - cr) * k, (cx + cr) * k, (cy + cr) * k],
                  fill=core + (255,))
    # M with a soft drop shadow for depth
    shadow = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).polygon(
        [(x * k, (y + 7) * k) for x, y in M_POLY], fill=(38, 16, 92, 90))
    overlay.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(9 * k)))
    d = ImageDraw.Draw(overlay)
    d.polygon([(x * k, y * k) for x, y in M_POLY], fill=(255, 255, 255, 255))
    # clip everything to the tile
    clipped = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    clipped.paste(overlay, (0, 0), tile_mask)
    img.alpha_composite(clipped)
    return img.resize((px, px), Image.LANCZOS)


def font(size, bold=True):
    name = 'NotoSans-Bold.ttf' if bold else 'NotoSans-Regular.ttf'
    return ImageFont.truetype(f'/usr/share/fonts/truetype/noto/{name}', size)


def lockup(master, height=320, dark=False):
    """Icon + wordmark + subtitle, transparent background."""
    icon = master.resize((height, height), Image.LANCZOS)
    w = height + 880
    img = Image.new('RGBA', (w, height), (0, 0, 0, 0))
    img.alpha_composite(icon, (0, 0))
    d = ImageDraw.Draw(img)
    x = int(height * 1.16)
    d.text((x, height * 0.16), 'AntiDetect Browser', font=font(int(height * 0.42)),
           fill=(255, 255, 255) if dark else INK)
    # letter-spaced subtitle
    sub = 'ANTI DETECT BROWSER'
    sf = font(int(height * 0.115))
    sx, sy = x + 4, height * 0.68
    for ch in sub:
        d.text((sx, sy), ch, font=sf, fill=(168, 182, 201) if dark else MUTED)
        sx += d.textlength(ch, font=sf) + height * 0.032
    return img.crop((0, 0, int(sx + 10), height))


def preview(master):
    W, H = 1680, 1300
    img = Image.new('RGB', (W, H), (255, 255, 255))
    d = ImageDraw.Draw(img)
    # top-left: icon on white
    ic = master.resize((420, 420), Image.LANCZOS)
    img.paste(ic, (70, 60), ic)
    d.text((70, 500), 'Icon on white', font=font(26, False), fill=MUTED)
    # top-right: full lockup on dark
    d.rounded_rectangle([620, 40, 1610, 560], radius=28, fill=(13, 18, 34))
    lk = lockup(master, 240, dark=True)
    img.paste(lk, (620 + (990 - lk.width) // 2, 150), lk)
    d.text((700, 500), 'Full lockup on dark', font=font(26, False),
           fill=(168, 182, 201))
    # small sizes row, bottom-aligned
    d.text((70, 600), 'Small sizes (actual pixels):  16   32   48   64   128   256',
           font=font(26, False), fill=MUTED)
    x = 70
    for sz in (16, 32, 48, 64, 128, 256):
        ic = master.resize((sz, sz), Image.LANCZOS)
        img.paste(ic, (x, 920 - sz), ic)
        x += sz + 56
    # full lockup on white
    lk = lockup(master, 260)
    img.paste(lk, (70, 980), lk)
    img.save(os.path.join(HERE, 'antidetect-browser-logo-preview.png'))


def main():
    write_svgs()
    master = render_icon(1024)
    for sz in (16, 32, 48, 64, 128, 256, 512, 1024):
        master.resize((sz, sz), Image.LANCZOS).save(
            os.path.join(HERE, f'antidetect-logo-{sz}.png'))
    master.resize((256, 256), Image.LANCZOS).save(
        os.path.join(HERE, 'favicon.ico'),
        sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    preview(master)
    print('done:', sorted(os.listdir(HERE)))


if __name__ == '__main__':
    main()
