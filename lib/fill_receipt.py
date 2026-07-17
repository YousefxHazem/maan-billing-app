import sys, json, os, io
from PIL import Image, ImageDraw, ImageFont
from PIL import features as PIL_features
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas as rl_canvas
from reportlab.lib.utils import ImageReader

# Some machines have Pillow installed without the optional libraqm shaping
# engine (this varies by OS / how Python was installed, and is out of our
# control). When raqm isn't available, PIL.Layout.RAQM plus direction/language
# kwargs raises a hard error instead of degrading gracefully, so we detect
# this up front and fall back to pre-shaping the Arabic text ourselves with
# arabic_reshaper + python-bidi (the standard approach used before raqm
# existed) and render with the basic layout engine instead. Verified via OCR
# that this fallback renders correct, readable Arabic.
HAS_RAQM = PIL_features.check("raqm")
if not HAS_RAQM:
    import arabic_reshaper
    from bidi.algorithm import get_display

BASE = os.path.dirname(os.path.abspath(__file__))
TEMPLATE_PATH = os.path.join(BASE, "..", "templates", "receipt_template.pdf")
FONT_PATH = os.path.join(BASE, "..", "templates", "fonts", "NotoSansArabic-Bold.ttf")

SCALE = 6  # pixels per point, for crisp raster text

# xRight / topFromPageTop are measured directly off the real template (distance from
# the visual top edge of the page, matching how the labels were located).
# topFromTop now uses each label's TOP edge (not bottom), so the filled-in value sits
# at the same height as the label text -- i.e. above the dotted writing line beneath it,
# instead of below it.
# topFromTop values below were measured empirically: rendered the BLANK template to
# an image and located each dotted line's real pixel position directly (not estimated
# from vector path bounding boxes, which turned out to be unreliable). Each field's
# topFromTop = (that line's true y) - (rendered text height at this size) - 6pt margin.
# Each field's line span (xLeft/xRight) below was measured directly off the
# real template: rendered the blank template at 300dpi, scanned for each
# field's actual printed line (a solid horizontal rule, not dotted -- verified
# by pixel density), and recorded its true left/right extent. Text is now
# centered within that measured span (xCenter, with maxWidth kept a bit
# narrower than the full span so text never touches the line's ends), instead
# of being right-aligned against the line's right edge only.
FIELDS = {
    "date":          {"xCenter": 578.0, "topFromTop": 212.5, "size": 21, "maxWidth": 196},
    "receiptNumber": {"xCenter": 169.8, "topFromTop": 215.0, "size": 21, "maxWidth": 112},
    "parentName":    {"xCenter": 387.0, "topFromTop": 269.0, "size": 21, "maxWidth": 503},
    "amountWords":   {"xCenter": 378.4, "topFromTop": 339.5, "size": 20, "maxWidth": 488},
    "service":       {"xCenter": 503.2, "topFromTop": 406.5, "size": 21, "maxWidth": 311},
    "otherNote":     {"xCenter": 261.0, "topFromTop": 167.5, "size": 15, "maxWidth": 252},  # sits on the real write-in line found at y~183, in front of "اخرى:"
}
TOTAL_FIELD = {"xCenter": 592.8, "topFromTop": 480.5, "size": 23, "maxWidth": 98}

# Exact centers of the real checkbox circles, measured directly off a rendered image
# of the blank template (located the lavender circle pixels themselves, not their
# vector bounding box, which previously gave the circle's top edge instead of its
# center) -- one small dot gets drawn inside whichever circle matches the payment method.
PAY_MARKS = {
    "cash":    (583.7, 175.3),
    "benefit": (520.5, 175.3),
    "other":   (457.3, 175.3),
}

def _make_font(px_size):
    layout_engine = ImageFont.Layout.RAQM if HAS_RAQM else ImageFont.Layout.BASIC
    font = ImageFont.truetype(FONT_PATH, px_size, layout_engine=layout_engine)
    try:
        font.set_variation_by_axes([900])  # heaviest weight (Black) the font supports
    except Exception:
        pass
    return font

def render_text_image(text, size_pt, max_width_pt=None):
    px_size = int(size_pt * SCALE)
    font = _make_font(px_size)

    if HAS_RAQM:
        draw_text = text
        kwargs = dict(direction="rtl", language="ar")
    else:
        draw_text = get_display(arabic_reshaper.reshape(text))
        kwargs = {}

    tmp = Image.new("RGBA", (10, 10), (0, 0, 0, 0))
    d = ImageDraw.Draw(tmp)
    bbox = d.textbbox((0, 0), draw_text, font=font, **kwargs)
    w = bbox[2] - bbox[0]
    h = bbox[3] - bbox[1]

    if max_width_pt and w / SCALE > max_width_pt:
        scale_factor = (max_width_pt * SCALE) / w
        px_size = max(8, int(px_size * scale_factor))
        font = _make_font(px_size)
        bbox = d.textbbox((0, 0), draw_text, font=font, **kwargs)
        w = bbox[2] - bbox[0]
        h = bbox[3] - bbox[1]

    pad = 4
    img = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.text((pad - bbox[0], pad - bbox[1]), draw_text, font=font, fill=(0, 0, 0, 255), **kwargs)
    return img

def draw_centered(c, text, field, page_top_y):
    if not text:
        return
    img = render_text_image(text, field["size"], field.get("maxWidth"))
    w_pt = img.width / SCALE
    h_pt = img.height / SCALE
    x = field["xCenter"] - w_pt / 2
    # convert "distance from visual top" to this overlay's own bottom-left-origin y
    y = page_top_y - field["topFromTop"] - h_pt
    c.drawImage(ImageReader(img), x, y, width=w_pt, height=h_pt, mask="auto")

# Test bills must never be mistaken for a real financial document if printed,
# photographed, or found later -- so every test receipt gets a large,
# semi-transparent red watermark stamped diagonally across the whole page,
# on top of everything else drawn above. Reuses render_text_image (the same
# Arabic-shaping-aware helper used for the real fields) rather than
# reportlab's own drawString, since drawString has no Arabic shaping support
# and would render the Arabic half of the watermark as broken/disconnected
# letters.
def draw_test_watermark(c, page_w, page_h):
    text = "TEST - نسخة تجريبية - غير رسمي"
    img = render_text_image(text, 34, max_width_pt=None).convert("RGBA")
    _, _, _, alpha = img.split()
    colored = Image.new("RGBA", img.size, (200, 30, 30, 0))
    # keep the original glyph shapes (via the alpha channel) but recolor to a
    # dampened red and cut opacity to ~30%, so the real fields underneath
    # stay fully readable.
    colored.putalpha(alpha.point(lambda p: int(p * 0.30)))
    rotated = colored.rotate(28, expand=True, resample=Image.BICUBIC)
    w_pt = rotated.width / SCALE
    h_pt = rotated.height / SCALE
    x = (page_w - w_pt) / 2
    y = (page_h - h_pt) / 2
    c.drawImage(ImageReader(rotated), x, y, width=w_pt, height=h_pt, mask="auto")

def main():
    payload = json.loads(sys.argv[1])

    reader = PdfReader(TEMPLATE_PATH)
    page = reader.pages[0]
    mb = page.mediabox
    page_w = float(mb.width)
    page_h = float(mb.height)
    mb_y0 = float(mb.lower_left[1])  # the template's own mediabox is NOT at y=0
    # merge_page() carries the overlay's absolute coordinates onto the template's own
    # coordinate space, so we have to add the template's y-origin back in -- empirically
    # verified (see dev notes), not just assumed.
    page_top_y = page_h + mb_y0

    buf = io.BytesIO()
    c = rl_canvas.Canvas(buf, pagesize=(page_w, page_h))

    draw_centered(c, payload["dateStr"], FIELDS["date"], page_top_y)
    draw_centered(c, payload["receiptNumber"], FIELDS["receiptNumber"], page_top_y)
    draw_centered(c, payload["parentName"], FIELDS["parentName"], page_top_y)
    draw_centered(c, payload["amountWords"], FIELDS["amountWords"], page_top_y)
    draw_centered(c, payload["serviceName"], FIELDS["service"], page_top_y)
    if payload.get("paymentMethod") == "other" and payload.get("otherNote"):
        draw_centered(c, payload["otherNote"], FIELDS["otherNote"], page_top_y)

    draw_centered(c, f'{payload["amount"]:.3f}', TOTAL_FIELD, page_top_y)

    mark = PAY_MARKS.get(payload.get("paymentMethod"))
    if mark:
        mx, top = mark
        my = page_top_y - top
        # small solid dot centered inside the template's own checkbox circle
        c.setFillColorRGB(0.11, 0.16, 0.42)
        c.circle(mx, my, 4.2, stroke=0, fill=1)

    if payload.get("isTest"):
        draw_test_watermark(c, page_w, page_h)

    c.save()
    buf.seek(0)

    overlay_reader = PdfReader(buf)
    overlay_page = overlay_reader.pages[0]
    page.merge_page(overlay_page)

    writer = PdfWriter()
    writer.add_page(page)
    out_path = payload["outPath"]
    with open(out_path, "wb") as f:
        writer.write(f)

    print(json.dumps({"ok": True, "outPath": out_path}))

if __name__ == "__main__":
    main()
