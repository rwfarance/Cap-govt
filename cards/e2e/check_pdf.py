"""Checks the PDFs saved by e2e/run.mjs.

For every PDF: the page is Letter (612 x 792 pt); rendered at 600 dpi, each card measures
3.375 x 2.125 in (CR80) within 0.01 in; every barcode decodes (Code 128) to the expected member
number; EURion rings (pure green) appear only in files whose name contains "eurion".

    pip install pillow zxing-cpp      # once
    python3 e2e/check_pdf.py e2e/out  # needs pdftoppm and pdfinfo (poppler)
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image
import zxingcpp

CARD_RGB = (47, 77, 66)  # card background #2f4d42
DPI = 600


def card_boxes(im):
    """Bounding boxes of the card backgrounds (connected runs of the card colour)."""
    w, h = im.size
    small = im.resize((w // 4, h // 4), Image.NEAREST)
    px = small.load()
    sw, sh = small.size
    seen = bytearray(sw * sh)
    boxes = []
    for y in range(sh):
        for x in range(sw):
            if seen[y * sw + x] or px[x, y] != CARD_RGB:
                continue
            stack = [(x, y)]
            seen[y * sw + x] = 1
            x0 = x1 = x
            y0 = y1 = y
            n = 0
            while stack:
                cx, cy = stack.pop()
                n += 1
                x0, x1, y0, y1 = min(x0, cx), max(x1, cx), min(y0, cy), max(y1, cy)
                for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
                    if 0 <= nx < sw and 0 <= ny < sh and not seen[ny * sw + nx] and px[nx, ny] == CARD_RGB:
                        seen[ny * sw + nx] = 1
                        stack.append((nx, ny))
            if n > 2000:
                boxes.append((x0 * 4, y0 * 4, x1 * 4 + 4, y1 * 4 + 4))
    # The decorative circles split off patches of the same colour inside a card: keep outer boxes only.
    def inside(a, b):
        return a != b and a[0] >= b[0] and a[1] >= b[1] and a[2] <= b[2] and a[3] <= b[3]
    return [a for a in boxes if not any(inside(a, b) for b in boxes)]


def exact_width(im, box):
    """Card width and height in pixels, measured along the middle row/column at full resolution."""
    x0, y0, x1, y1 = box
    px = im.load()
    my = (y0 + y1) // 2
    mx = (x0 + x1) // 2
    row = [x for x in range(max(0, x0 - 8), min(im.width, x1 + 8)) if px[x, my] == CARD_RGB or _dark(px[x, my])]
    col = [y for y in range(max(0, y0 - 8), min(im.height, y1 + 8)) if px[mx, y] == CARD_RGB or _dark(px[mx, y])]
    return (max(row) - min(row) + 1), (max(col) - min(col) + 1)


def _dark(p):
    # Anything on the card that isn't paper white counts (text, rings, lines on the card).
    return sum(p) < 600


def main(folder):
    folder = Path(folder)
    expected = json.loads((folder / "expected.json").read_text()) if (folder / "expected.json").exists() else {}
    failures = 0
    for pdf in sorted(folder.glob("*.pdf")):
        info = subprocess.run(["pdfinfo", str(pdf)], capture_output=True, text=True, check=True).stdout
        size_ok = "612 x 792 pts" in info
        pages = int(next(line.split()[-1] for line in info.splitlines() if line.startswith("Pages:")))
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["pdftoppm", "-r", str(DPI), "-png", str(pdf), f"{tmp}/p"], check=True)
            codes, sizes, green = [], [], 0
            for png in sorted(Path(tmp).glob("p*.png")):
                im = Image.open(png).convert("RGB")
                for box in card_boxes(im):
                    w, h = exact_width(im, box)
                    sizes.append((w / DPI, h / DPI))
                    crop = im.crop((max(0, box[0] - 20), max(0, box[1] - 20), box[2] + 20, box[3] + 20))
                    codes += [r.text for r in zxingcpp.read_barcodes(crop) if r.format.name == "Code128"]
                    data = crop.tobytes()
                    green += sum(1 for i in range(0, len(data), 3) if data[i + 1] > 200 and data[i] < 60 and data[i + 2] < 60)
        wants_eurion = "eurion" in pdf.name
        size_bad = [s for s in sizes if abs(s[0] - 3.375) > 0.01 or abs(s[1] - 2.125) > 0.01]
        exp = expected.get(pdf.name)
        problems = []
        if not size_ok:
            problems.append("page is not Letter")
        if not sizes:
            problems.append("no card found")
        if size_bad:
            problems.append(f"card size off: {size_bad}")
        if len(codes) != len(sizes):
            problems.append(f"{len(sizes)} cards but {len(codes)} barcodes decoded")
        if exp and exp not in codes:
            problems.append(f"barcode {codes} != expected {exp}")
        if wants_eurion and green == 0:
            problems.append("no EURion rings found")
        if not wants_eurion and green > 0:
            problems.append("EURion rings in the plain file")
        status = "PASS" if not problems else "FAIL"
        failures += bool(problems)
        print(f"{status}  {pdf.name}: {pages} page(s), {len(sizes)} card(s), sizes "
              f"{sorted(set((round(w, 3), round(h, 3)) for w, h in sizes))}, barcodes {codes[:3]}{'...' if len(codes) > 3 else ''}, "
              f"green px {green}" + (f"  <- {'; '.join(problems)}" if problems else ""))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "e2e/out")
