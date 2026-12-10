#!/usr/bin/env python3
"""Generate crisp PNG icons (16, 48, 128) matching the bilingual subtitle player-toggle design without external dependencies."""
import math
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


def rounded_rect_sdf(px, py, x0, y0, x1, y1, r):
    cx = (x0 + x1) * 0.5
    cy = (y0 + y1) * 0.5
    hw = (x1 - x0) * 0.5 - r
    hh = (y1 - y0) * 0.5 - r
    dx = max(abs(px - cx) - hw, 0.0)
    dy = max(abs(py - cy) - hh, 0.0)
    return math.hypot(dx, dy) - r


def lerp(a, b, t):
    return a + (b - a) * max(0.0, min(1.0, t))


def sample_color(nx, ny):
    """Sample RGBA in normalized [0, 1] x [0, 1] coordinates matching TOGGLE_ICON_SVG."""
    # Outer rounded badge
    outer = rounded_rect_sdf(nx, ny, 0.04, 0.04, 0.96, 0.96, 0.22)
    if outer > 0.0:
        return (0.0, 0.0, 0.0, 0.0)

    # Background: deep slate-navy gradient (#0f172a -> #1e3a8a)
    t = (nx + ny) * 0.5
    r = lerp(15.0, 30.0, t)
    g = lerp(23.0, 58.0, t)
    b = lerp(42.0, 138.0, t)

    # Subtitle card frame (matches 24x24 viewBox scaled cleanly into badge)
    frame_outer = rounded_rect_sdf(nx, ny, 0.13, 0.21, 0.87, 0.79, 0.14)
    frame_inner = rounded_rect_sdf(nx, ny, 0.20, 0.28, 0.80, 0.72, 0.08)

    if frame_outer <= 0.0 and frame_inner > 0.0:
        # Sky-to-royal blue gradient border (#38bdf8 -> #3b82f6)
        ft = (nx - 0.13) / 0.74 * 0.6 + (ny - 0.21) / 0.58 * 0.4
        r = lerp(56.0, 59.0, ft)
        g = lerp(189.0, 130.0, ft)
        b = lerp(248.0, 246.0, ft)
    elif frame_inner <= 0.0:
        # Slightly darker inner scrim for maximum subtitle-bar contrast
        r, g, b = 15.0, 23.0, 42.0

        # Top white bar (original subtitle line)
        top_bar = rounded_rect_sdf(nx, ny, 0.25, 0.36, 0.75, 0.465, 0.05)
        # Bottom warm-gold split bars (translated bilingual line)
        bot_bar_a = rounded_rect_sdf(nx, ny, 0.25, 0.54, 0.575, 0.645, 0.05)
        bot_bar_b = rounded_rect_sdf(nx, ny, 0.62, 0.54, 0.75, 0.645, 0.05)

        if top_bar <= 0.0:
            r, g, b = 255.0, 255.0, 255.0
        elif bot_bar_a <= 0.0 or bot_bar_b <= 0.0:
            gt = (nx - 0.25) / 0.50
            r = lerp(253.0, 245.0, gt)
            g = lerp(224.0, 158.0, gt)
            b = lerp(71.0, 11.0, gt)

    return (r, g, b, 255.0)


def render_icon(size):
    # 4x4 supersampling for crisp anti-aliased edges at 16, 48, and 128 px
    ss = 4
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            ar = ag = ab = aa = 0.0
            for sy in range(ss):
                ny = (y + (sy + 0.5) / ss) / size
                for sx in range(ss):
                    nx = (x + (sx + 0.5) / ss) / size
                    sr, sg, sb, sa = sample_color(nx, ny)
                    w = sa / 255.0
                    ar += sr * w
                    ag += sg * w
                    ab += sb * w
                    aa += sa
            n = ss * ss
            alpha = aa / n
            if alpha <= 0.5:
                row.extend((0, 0, 0, 0))
            else:
                wsum = aa / 255.0
                row.extend((
                    int(round(ar / wsum)),
                    int(round(ag / wsum)),
                    int(round(ab / wsum)),
                    int(round(alpha)),
                ))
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
