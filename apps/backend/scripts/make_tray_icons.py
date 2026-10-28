#!/usr/bin/env python3
"""Regenerate the two-tone tray icons (hourglass only) from the app icon.

dark  -> white hourglass, used on dark surfaces
light -> black hourglass, used on light surfaces
"""
import sys
from collections import deque
from PIL import Image

SRC = sys.argv[1] if len(sys.argv) > 1 else "icons/icon.png"
OUT_DARK = "icons/tray-32x32-dark.png"
OUT_LIGHT = "icons/tray-32x32-light.png"
SIZE = 32
PAD = 2          # breathing room inside the 32px canvas
BG_LUM = 77      # measured luminance of the gradient background
FG_LUM = 128     # white elements read ~255; keep a hard split well above BG


def soft_whiteness(lum, a):
    """0 on the gradient, 255 on pure white, smooth in between (anti-aliasing)."""
    if a <= 128:
        return 0
    v = (lum - BG_LUM) / (FG_LUM_MAX - BG_LUM)
    return int(max(0, min(1, v)) * 255)


FG_LUM_MAX = 255


def main():
    im = Image.open(SRC).convert("RGBA")
    w, h = im.size
    px = im.load()

    lum = [[0] * w for _ in range(h)]
    alpha = [[0] * w for _ in range(h)]
    hard = [[False] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            L = r * 0.299 + g * 0.587 + b * 0.114
            lum[y][x] = L
            alpha[y][x] = a
            hard[y][x] = a > 128 and L > FG_LUM

    # Connected components (8-neighbor). The hourglass is the large central
    # blobs; ring ticks are all tiny. size > MIN keeps exactly the hourglass.
    seen = [[False] * w for _ in range(h)]
    in_hg = [[False] * w for _ in range(h)]
    minx = miny = 10 ** 9
    maxx = maxy = -1
    MIN = 1000
    for y in range(h):
        for x in range(w):
            if hard[y][x] and not seen[y][x]:
                q = deque([(x, y)])
                seen[y][x] = True
                cells = []
                while q:
                    cx, cy = q.popleft()
                    cells.append((cx, cy))
                    for dx in (-1, 0, 1):
                        for dy in (-1, 0, 1):
                            nx, ny = cx + dx, cy + dy
                            if 0 <= nx < w and 0 <= ny < h and hard[ny][nx] and not seen[ny][nx]:
                                seen[ny][nx] = True
                                q.append((nx, ny))
                if len(cells) > MIN:
                    for cx, cy in cells:
                        in_hg[cy][cx] = True
                    for cx, cy in cells:
                        if cx < minx: minx = cx
                        if cx > maxx: maxx = cx
                        if cy < miny: miny = cy
                        if cy > maxy: maxy = cy

    if maxx < 0:
        sys.exit("hourglass not found")

    # Dilate the hourglass by DIL so the anti-aliased fringe just outside the
    # hard mask is kept; alpha there comes from soft_whiteness.
    DIL = 2
    keep = [[False] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            if in_hg[y][x]:
                for dx in range(-DIL, DIL + 1):
                    for dy in range(-DIL, DIL + 1):
                        nx, ny = x + dx, y + dy
                        if 0 <= nx < w and 0 <= ny < h and alpha[ny][nx] > 128:
                            keep[ny][nx] = True

    aw = maxx - minx + 1
    ah = maxy - miny + 1
    mask = Image.new("L", (aw, ah), 0)
    mp = mask.load()
    for y in range(ah):
        for x in range(aw):
            gy, gx = miny + y, minx + x
            if keep[gy][gx]:
                mp[x, y] = soft_whiteness(lum[gy][gx], alpha[gy][gx])

    # Fit the hourglass (taller than wide) into a SIZE x SIZE canvas, centered,
    # preserving aspect ratio.
    avail = SIZE - 2 * PAD
    scale = min(avail / aw, avail / ah)
    nw, nh = max(1, round(aw * scale)), max(1, round(ah * scale))
    small = mask.resize((nw, nh), Image.LANCZOS)

    final = Image.new("L", (SIZE, SIZE), 0)
    ox, oy = (SIZE - nw) // 2, (SIZE - nh) // 2
    final.paste(small, (ox, oy))
    A = final  # alpha channel

    for out, lv in ((OUT_DARK, 255), (OUT_LIGHT, 0)):
        icon = Image.merge("LA", (Image.new("L", (SIZE, SIZE), lv), A))
        icon.save(out)
        print(f"wrote {out}  mark={lv}  content={nw}x{nh} centered")


if __name__ == "__main__":
    main()
