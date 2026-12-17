"""Render the original ribbon G concepts. Pass --select after a design is approved."""

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parent.parent
SIDE = 768
CONCEPTS = (
    ("Cloud", "#F8FAFF", 14, ("#FF674E", "#FFD768", "#49BBBF", "#3579FC")),
    ("Orbit", "#F4F7FF", 12, ("#FA6F80", "#FFD36D", "#48CDB9", "#456AF2")),
    ("Night", "#141C30", 14, ("#FF8069", "#FFDE6A", "#46D5C0", "#6D8FFF")),
)


def render(concept, shrink=1):
    _, background, stroke, palette = concept
    scale = SIDE / 100 * shrink
    points = [(69, 34), (63, 27), (49, 24), (37, 28), (27, 38),
              (24, 51), (28, 64), (38, 73), (51, 76), (63, 72),
              (72, 62), (74, 50), (52, 50)]
    if concept[0] == "Orbit":
        points = [(70, 30), (62, 25), (49, 24), (35, 30), (25, 41),
                  (23, 54), (28, 67), (40, 76), (54, 77), (66, 71),
                  (74, 61), (75, 49), (56, 49)]
    # Smooth the orbit with Catmull–Rom interpolation. Keep the bar straight.
    orbit = points[:11]
    curve = []
    for index in range(len(orbit) - 1):
        a, b, c, d = (orbit[min(max(index + offset, 0), len(orbit) - 1)]
                      for offset in (-1, 0, 1, 2))
        for step in range(24):
            t = step / 24
            curve.append(tuple(
                (2*b[k] + (-a[k]+c[k])*t + (2*a[k]-5*b[k]+4*c[k]-d[k])*t*t
                 + (-a[k]+3*b[k]-3*c[k]+d[k])*t*t*t) / 2 for k in (0, 1)
            ))
    curve.extend(points[10:])
    curve = [tuple(SIDE / 2 + (v - 50) * scale for v in p) for p in curve]
    mask = Image.new("L", (SIDE, SIDE))
    draw = ImageDraw.Draw(mask)
    radius = stroke * scale / 2
    draw.line(curve, fill=255, width=round(2 * radius), joint="curve")
    for x, y in curve:
        draw.ellipse((x-radius, y-radius, x+radius, y+radius), fill=255)

    colors = [tuple(bytes.fromhex(color[1:])) for color in palette]
    gradient = Image.new("RGB", mask.size)
    pixels = gradient.load()
    for y in range(SIDE):
        for x in range(SIDE):
            if not mask.getpixel((x, y)):
                continue
            progress = max(0, min(2.999, ((y-130)*0.85 + (490-x)*0.35) / 148))
            i = int(progress)
            mix = progress - i
            pixels[x, y] = tuple(round(a+(b-a)*mix) for a, b in zip(colors[i], colors[i+1]))
    image = Image.new("RGB", mask.size, background)
    image.paste(gradient, mask=mask)
    return image


def preview(images):
    board = Image.new("RGB", (872, 386), "#E8EAED")
    draw = ImageDraw.Draw(board)
    font = ImageFont.load_default(size=18)
    for index, (image, concept) in enumerate(zip(images, CONCEPTS)):
        x = 20 + index * 288
        draw.text((x, 14), f"{index+1:02d}  {concept[0]}", fill="#202124", font=font)
        for size, left, top in ((256, x, 46), (48, x, 318)):
            mask = Image.new("L", (size, size))
            ImageDraw.Draw(mask).rounded_rectangle((0, 0, size-1, size-1), size // 5, fill=255)
            board.paste(image.resize((size, size), Image.Resampling.LANCZOS), (left, top), mask)
        draw.text((x + 60, 332), "48 px", fill="#5F6368", font=font)
    board.quantize(colors=256).save(ROOT / "icon-preview.png", optimize=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--select", type=int, choices=range(1, len(CONCEPTS) + 1))
    args = parser.parse_args()
    images = [render(concept) for concept in CONCEPTS]
    preview(images)
    if args.select is None:
        return
    image = images[args.select - 1]
    for size in (96, 180, 192, 512):
        image.resize((size, size), Image.Resampling.LANCZOS).save(
            ROOT / "assets" / f"icon-{size}.png", optimize=True
        )
    render(CONCEPTS[args.select - 1], shrink=0.88).resize(
        (512, 512), Image.Resampling.LANCZOS
    ).save(ROOT / "assets" / "icon-maskable-512.png", optimize=True)


if __name__ == "__main__":
    main()
