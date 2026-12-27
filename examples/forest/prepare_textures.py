"""Pack ordinary PBR textures into the maps the forest uses.

python prepare_textures.py <sources.json> [--out textures] [--size 2048]

README.md describes sources.json. Needs numpy and Pillow."""
import argparse, json, os
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
GROUND, BARK = ('needles', 'leaves', 'moss', 'grass'), ('oak', 'pine', 'birch', 'spruce', 'beech', 'maple')
ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument('sources'); ap.add_argument('--out', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'textures'))
ap.add_argument('--size', type=int, default=2048, help='pixels of the colour maps; normal maps are half that')
args = ap.parse_args()
sources = json.load(open(args.sources, encoding='utf-8'))
base = os.path.join(os.path.dirname(os.path.abspath(args.sources)), sources.get('folder', ''))
FIELDS = {'albedo', 'normal', 'ao', 'height', 'green', 'saturation', 'tint', 'even', 'repeat', 'credit'}

def fail(message): raise SystemExit('Error: ' + message)
def load(slot, s, key, size):
    p = os.path.join(base, s[key])
    if not os.path.isfile(p): fail(f'{slot}: no file {p}')
    im = Image.open(p)
    if im.width != im.height: print(f'{slot}: {s[key]} is {im.width} x {im.height}; it will be squeezed to a square')
    if im.mode.startswith('I'):   # 16-bit greyscale
        a = np.asarray(im).astype(np.float32); a = np.repeat((a / 65535)[..., None], 3, 2); im = Image.fromarray((a * 255).astype(np.uint8))
    return np.asarray(im.convert('RGB').resize((size, size), Image.BOX)).astype(np.float32) / 255

def normal(slot, s, size):
    """Green pointing up the image. The slopes of a real surface have no curl, which holds for only one sign of green."""
    n, green = load(slot, s, 'normal', size), s.get('green', 'auto')
    if green not in ('auto', 'up', 'down'): fail(f'{slot}: green must be auto, up or down')
    if green == 'auto':
        c = -np.corrcoef(np.gradient(n[..., 0], axis=0).ravel(), np.gradient(n[..., 1], axis=1).ravel())[0, 1]
        if abs(c) < 0.2: fail(f'{slot}: cannot tell the green direction of {s["normal"]} (correlation {c:.2f}). Set "green": "up" for OpenGL maps or "down" for DirectX maps')
        green = 'up' if c > 0 else 'down'
        print(f'{slot}: green points {green} ({c:.2f})')
    if green == 'down': n[..., 1] = 1 - n[..., 1]
    return n

def save(name, a, quality):
    p = os.path.join(args.out, name)
    Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8)).save(p, quality=quality, method=6)
    print(f'{name} {a.shape[1]} px, {os.path.getsize(p) / 1e6:.2f} MB')

def even_out(a, keep, sigma=0.06):
    """Take out most of the differences between parts of the tile, which would show as a repeating pattern from afar."""
    f = np.fft.fftfreq(a.shape[0])
    gauss = np.exp(-2 * (np.pi * sigma * a.shape[0]) ** 2 * (f[:, None] ** 2 + f[None, :] ** 2))
    broad = np.stack([np.fft.ifft2(np.fft.fft2(a[..., c]) * gauss).real for c in range(3)], -1)
    return a * (broad.mean((0, 1)) / broad) ** keep

def colour(slot, s, a):
    grey = (a @ np.array([.2126, .7152, .0722], np.float32))[..., None]
    return (grey + (a - grey) * s.get('saturation', 1)) * np.array(s.get('tint', [1, 1, 1]), np.float32)

def ground(slot, s):
    a = load(slot, s, 'albedo', args.size)
    a = even_out(a, s.get('even', 0.75))
    if 'ao' in s: o = load(slot, s, 'ao', args.size)[..., :1]; a = a * (0.35 + 0.65 * o / o.mean())
    a = np.clip(colour(slot, s, a), 0, 1)
    save(f'ground_{slot}_albedo.webp', a, 86); save(f'ground_{slot}_normal.webp', normal(slot, s, args.size // 2), 92)
    linear = np.where(a < .04045, a / 12.92, ((a + .055) / 1.055) ** 2.4)
    return 'ground', slot, {'mean': [round(float(x), 4) for x in linear.mean((0, 1))], 'credit': s.get('credit')}

def bark(slot, s):
    save(f'bark_{slot}_albedo.webp', colour(slot, s, even_out(load(slot, s, 'albedo', args.size), s.get('even', 0))), 86)
    save(f'bark_{slot}_normal.webp', normal(slot, s, args.size // 2), 92)
    key = 'height' if 'height' in s else 'ao'
    if key not in s: fail(f'bark {slot}: needs a height or an ao map')
    h = load(slot, s, key, args.size // 2)[..., 0]
    lo, hi = np.percentile(h, (1, 99))
    if hi - lo < 0.01: fail(f'bark {slot}: {s[key]} is flat')
    h = np.clip((h - lo) / (hi - lo), 0, 1)
    # Occlusion, roughness, metalness: the layout of the generator's own bark maps.
    save(f'bark_{slot}_orm.webp', np.dstack([0.45 + 0.55 * h, 0.95 - 0.15 * h, np.zeros_like(h)]), 90)
    return 'bark', slot, {'repeat': s.get('repeat', 1), 'credit': s.get('credit')}

jobs = []
for group, slots, work in (('ground', GROUND, ground), ('bark', BARK, bark)):
    given = sources.get(group, {})
    if set(given) != set(slots): fail(f'"{group}" must have exactly these entries: {", ".join(slots)}. Missing: {sorted(set(slots) - set(given))}, unknown: {sorted(set(given) - set(slots))}')
    for slot, s in given.items():
        if set(s) - FIELDS: fail(f'{slot}: unknown settings {sorted(set(s) - FIELDS)}')
        for key in ('albedo', 'normal'):
            if key not in s: fail(f'{slot}: no "{key}"')
        jobs.append((work, slot, s))
os.makedirs(args.out, exist_ok=True)
manifest = {'ground': {}, 'bark': {}}
with ThreadPoolExecutor(5) as ex:
    for group, slot, info in ex.map(lambda j: j[0](j[1], j[2]), jobs): manifest[group][slot] = info
json.dump(manifest, open(os.path.join(args.out, 'textures.json'), 'w', encoding='utf-8'), indent=1)
