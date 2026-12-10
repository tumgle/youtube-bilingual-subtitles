#!/usr/bin/env python3
"""Generate crisp PNG icons (16, 48, 128) for the extension without external dependencies."""
import os
import struct
import zlib

OUT_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "public",
    "icons",
)


def make_png(width, height, rgba_rows):
    def chunk(tag, data):
        return (
            struct.pack("!I", len(data))
            + tag
            + data
            + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw = b"".join(b"\x00" + bytes(row) for row in rgba_rows)
    ihdr = struct.pack("!IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def render_icon(size):
    rows = []
    radius = size * 0.22
    for y in range(size):
        row = bytearray()
        for x in range(size):
            # Rounded rectangle SDF
            cx = min(max(x + 0.5, radius), size - radius)
            cy = min(max(y + 0.5, radius), size - radius)
            dist = ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2) ** 0.5
            alpha = 255 if dist <= radius - 0.5 else (0 if dist >= radius + 0.5 else int(255 * (radius + 0.5 - dist)))

            if alpha == 0:
                row.extend((0, 0, 0, 0))
                continue

            # Gradient background: deep indigo -> vibrant blue-red accent
            t = (x + y) / (2.0 * size)
            r = int(220 * (1 - t) + 185 * t)
            g = int(38 * (1 - t) + 28 * t)
            b = int(38 * (1 - t) + 92 * t)

            nx = (x + 0.5) / size
            ny = (y + 0.5) / size

            # Draw two subtitle bars (white original bar + warm gold bilingual bar) + mini sidebar frame
            in_top_bar = (0.18 <= nx <= 0.82) and (0.28 <= ny <= 0.42)
            in_bot_bar_1 = (0.18 <= nx <= 0.62) and (0.52 <= ny <= 0.64)
            in_bot_bar_2 = (0.68 <= nx <= 0.82) and (0.52 <= ny <= 0.64)
            in_third_bar = (0.18 <= nx <= 0.72) and (0.72 <= ny <= 0.80)

            if in_top_bar:
                r, g, b = 255, 255, 255
            elif in_bot_bar_1 or in_bot_bar_2:
                r, g, b = 253, 224, 71  # bright subtitle gold
            elif in_third_bar:
                r, g, b = 255, 255, 255

            row.extend((r, g, b, alpha))
        rows.append(row)
    return make_png(size, size, rows)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for sz in (16, 48, 128):
        path = os.path.join(OUT_DIR, f"icon{sz}.png")
        with open(path, "wb") as f:
            f.write(render_icon(sz))
        print(f"Generated {path}")


if __name__ == "__main__":
    main()
