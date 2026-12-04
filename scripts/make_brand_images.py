"""Generate raster brand images for Paperly PDF.

Social scrapers (Facebook, LinkedIn, Slack, iMessage) and iOS home screens
require raster images; the SVG og-image/apple-touch-icon the site used before
renders blank everywhere that matters. This script draws the same brand design
as PNG into public/.

Run once (or after a rebrand): python3 scripts/make_brand_images.py
"""
from PIL import Image, ImageDraw, ImageFont

DARK = (18, 33, 26)      # #12211a
CREAM = (247, 244, 236)  # #f7f4ec
LIME = (217, 242, 108)   # #d9f26c
MUTED = (143, 160, 150)  # #8fa096
SOFT = (201, 211, 203)   # #c9d3cb

SERIF_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf"
SANS = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
SANS_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def draw_doc_icon(draw: ImageDraw.ImageDraw, x: int, y: int, size: int) -> None:
    """Rounded-square app icon with the folded-document glyph."""
    radius = size // 4
    draw.rounded_rectangle([x, y, x + size, y + size], radius=radius, fill=CREAM)
    # Document: folded corner, lime fold
    pad = size * 0.28
    fold = size * 0.14
    left, top = x + pad, y + pad * 0.75
    right, bottom = x + size - pad, y + size - pad * 0.8
    draw.polygon(
        [(left, top), (right - fold, top), (right, top + fold), (right, bottom), (left, bottom)],
        fill=DARK,
    )
    draw.polygon(
        [(right - fold, top), (right - fold, top + fold), (right, top + fold)],
        fill=LIME,
    )
    # Text lines
    line_h = max(2, size * 0.045)
    for i, frac in enumerate((0.55, 0.72, 0.86)):
        ly = top + (bottom - top) * frac
        lx = left + (right - left) * 0.16
        lr = right - (right - left) * (0.16 if i < 2 else 0.42)
        draw.rounded_rectangle([lx, ly, lr, ly + line_h], radius=line_h / 2, fill=CREAM)


def make_og(path: str) -> None:
    w, h = 1200, 630
    img = Image.new("RGB", (w, h), DARK)
    draw = ImageDraw.Draw(img)
    draw_doc_icon(draw, 72, 72, 88)
    f_head = ImageFont.truetype(SERIF_BOLD, 68)
    f_body = ImageFont.truetype(SANS, 27)
    f_small = ImageFont.truetype(SANS, 23)
    f_site = ImageFont.truetype(SANS_BOLD, 22)
    draw.text((72, 236), "Every PDF tool.", font=f_head, fill=CREAM)
    draw.text((72, 320), "Nowhere to upload.", font=f_head, fill=LIME)
    draw.text((72, 428), "51 private PDF tools that run in your browser.", font=f_body, fill=SOFT)
    draw.text((72, 480), "Merge · OCR · Redact · Forms · Ask · Inspect · Sanitize · Convert", font=f_small, fill=MUTED)
    draw.text((72, 550), "paperlypdf.com", font=f_site, fill=LIME)
    img.save(path, "PNG", optimize=True)
    print(f"wrote {path} ({w}x{h})")


def make_touch_icon(path: str) -> None:
    size = 180
    img = Image.new("RGB", (size, size), DARK)
    draw = ImageDraw.Draw(img)
    draw_doc_icon(draw, 0, 0, size)
    img.save(path, "PNG", optimize=True)
    print(f"wrote {path} ({size}x{size})")


if __name__ == "__main__":
    import os

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    make_og(os.path.join(root, "public", "og-image.png"))
    make_touch_icon(os.path.join(root, "public", "icons", "apple-touch-icon.png"))
