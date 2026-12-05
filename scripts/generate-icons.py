"""Regenerate the three public app icons with Python's standard library."""
import math
from pathlib import Path
import struct
import zlib

output = Path(__file__).resolve().parents[1] / 'public' / 'icons'
output.mkdir(exist_ok=True)


def pixel(x, y):
    # Vector geometry in a 512-unit square, inside the maskable icon safe area.
    background, border, lens = (21, 30, 27), (172, 214, 190), (42, 65, 53)
    dx, dy = max(abs(x - 256) - 106, 0), max(abs(y - 256) - 86, 0)
    if math.hypot(dx, dy) < 32:
        return border
    if 362 < x < 403 and abs(y - 256) < (x - 350) * .85:
        return border
    return background


def sample(x, y):
    color = pixel(x, y)
    r = math.hypot(x - 245, y - 256)
    if r < 66:
        color = (21, 30, 27)
    if r < 48:
        color = (72, 110, 88)
    if r < 30:
        color = (172, 214, 190)
    if math.hypot(x - 237, y - 246) < 10:
        color = (222, 243, 231)
    return color


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))


for name, size in [('apple-touch-icon.png', 180), ('icon-192.png', 192), ('icon-512.png', 512)]:
    rows = bytearray()
    for y in range(size):
        rows.append(0)
        for x in range(size):
            samples = [sample((x + sx) * 512 / size, (y + sy) * 512 / size) for sx in (.25, .75) for sy in (.25, .75)]
            rows.extend(round(sum(c[i] for c in samples) / 4) for i in range(3))
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(bytes(rows), 9)) + chunk(b'IEND', b'')
    (output / name).write_bytes(data)
