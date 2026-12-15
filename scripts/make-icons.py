from pathlib import Path

from PIL import Image, ImageDraw

# Matches the unfoldjson.com look: ink tile, paper braces, vermilion "unfold" chevron.
SIZE = 128
SCALE = 4
INK = "#19150f"
PAPER = "#f3ecda"
VERMILION = "#b92f12"
OUTPUT = Path(__file__).resolve().parents[1] / "icons"


def scaled(points):
    return [(x * SCALE, y * SCALE) for x, y in points]


def stroke(draw, points, width, colour):
    draw.line(scaled(points), fill=colour, width=width * SCALE, joint="curve")
    radius = width * SCALE / 2
    for x, y in (points[0], points[-1]):
        x, y = x * SCALE, y * SCALE
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=colour)


def main():
    image = Image.new("RGBA", (SIZE * SCALE, SIZE * SCALE))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((0, 0, SIZE * SCALE - 1, SIZE * SCALE - 1),
                           radius=27 * SCALE, fill=INK)
    brace = [(48, 30), (41, 30), (37, 34), (37, 50), (31, 57),
             (37, 64), (37, 80), (41, 84), (48, 84)]
    stroke(draw, brace, 8, PAPER)
    stroke(draw, [(128 - x, y) for x, y in brace], 8, PAPER)
    stroke(draw, [(52, 89), (64, 101), (76, 89)], 7, VERMILION)

    OUTPUT.mkdir(exist_ok=True)
    for size in (16, 32, 48, 128):
        image.resize((size, size), Image.Resampling.LANCZOS).save(OUTPUT / f"{size}.png")


if __name__ == "__main__":
    main()
