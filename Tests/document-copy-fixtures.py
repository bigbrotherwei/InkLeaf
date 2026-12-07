"""Make synthetic 365-line field notes and twenty distinct full-size PNGs."""
from pathlib import Path
from base64 import b64encode
import random
import struct
import sys
import zlib

root = Path(sys.argv[1])
root.mkdir(exist_ok=True)
media = root / "media"
media.mkdir(exist_ok=True)
def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind+data))

for i in range(20):
    width, height = [(800,500), (1024,768)][i % 2]
    strip = bytes(((x // 8 + (x % 17) * (i+1)) % 128) for x in range(width+256))
    rows = bytearray()
    rng = random.Random(119+i)
    for y in range(height):
        offset = ((y*i + y//8) % 256)
        rows.extend(b"\0" + bytes(rng.randrange(128) for _ in range(100)) + strip[offset:offset+width-100])
    palette = bytes(channel for n in range(128) for channel in ((n*5+i*10)%256,(n*3)%256,(175+n)%256))
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR",struct.pack(">IIBBBBB",width,height,8,3,0,0,0)) +
           chunk(b"PLTE",palette) + chunk(b"IDAT",zlib.compress(rows)) + chunk(b"IEND",b""))
    (media / f"plate{i+1:02d}.png").write_bytes(png)
parts = ["# Lunar notebook", "FirstParagraph redwood", "LandingTarget pastel moon"]
pnum = 0
for i in range(8):
    count = (3,5,4,6)[i % 4]
    parts.append("## 星册 " + str(i+1))
    cells = [["图样"+str(col) for col in range(count)], ["---"]*count]
    cells += [[f"色卡{i+1}行{row}格{col}" for col in range(count)] for row in range(1,21)]
    parts.append("\n".join("| " + " | ".join(row) + " |" for row in cells))
    for j in range(6 + (i < 7)):
        parts.append(f"FernLeaf{pnum:04} 画册。")
        pnum += 1
    if i in (1,5): parts.append("```c\nint lamp = 4;\n```")
    for n in range(2 + (i < 4)):
        k = i*2 + min(i,4) + n + 1
        parts.append(f"![虚构色彩图版{k:02}](media/plate{k:02}.png)")
parts.append("LastParagraph bluebird")
source = "\n\n".join(parts) + "\n"
# Tune the amount of prose without changing the image/table count.
idx = [i for i,part in enumerate(parts) if part.startswith("FernLeaf")]
delta = 21385-len(source)
words = "白鹭穿过雾林，拾起松果刻在纸上的灰蓝色纹路。"
for n,i in enumerate(idx):
    qty = delta//len(idx) + (n < delta%len(idx))
    parts[i] += (words*(qty//len(words)+1))[:qty]
local = "\n\n".join(parts) + "\n"
(root / "local.md").write_text(local)
inline = local
for p in sorted(media.glob("*.png")):
    inline = inline.replace("media/"+p.name,"data:image/png;base64,"+b64encode(p.read_bytes()).decode())
(root / "inline.md").write_text(inline)
print(f"Fixture {len(local)} characters, {len(local.splitlines())} lines, 8 tables, 20 images, {len(inline)} characters embedded")
