# Forest demo
[YouTube video](https://www.youtube.com/watch?v=J7Ou4uhaYaA&list=PLXY4hbJ_UnvDpOG_K9x88SdssDpdVIiAQ)

An endless forest you can fly over or walk through, made with TreeGen trees. It tests how well levels of detail hide their changes.

TreeGen itself is by SamG. Video: [TreeGen Studio | 100 trees in Unity, Unreal Engine, Godot and Blender](https://www.youtube.com/watch?v=YPlR0Tr0738)

This branch adds the demo in [`examples/forest`](../examples/forest) to [TreeGen Studio](https://github.com/SamG-Coder/ProcThreeTree). The [original README](../README.md) describes the tree generator.

![The forest from the air and on foot](../examples/forest/preview.webp)

- Six tree species with 10 mesh tiers each, then impostors, then treetop cards out to 2.8 km. Tiers cross-fade with a dither.
- Bark and branches are simplified by [decimate](https://github.com/pjbaron/decimate). Leaves are thinned by TreeGen.
- Sun shadows to 100 m, soft blob shadows beyond, clouds with moving shadows, and distance haze.
- Meadows with grass blades and flowers, bushes, bracken and foxgloves.
- Everything is worked out from the position in the world, so the same place always looks the same.

## Run it

You need Node.js 22.12+ and a browser with WebGL2. The demo is heavy: use a computer with a separate graphics card.

```sh
npm ci                          # once, in the root of the repository
node examples/forest/forest.mjs
```

It opens `http://127.0.0.1:8791/`. Loading takes about half a minute, because the trees are grown in the browser. Press **G** to walk. All keys are listed on screen.

| Option | Use |
|---|---|
| `--textures=DIR` | Use your own packed textures (see below) |
| `--port=N` | Use another port |
| `--no-open` | Do not open the browser |

Add `?s=1160` to the address to start 1160 m along the path, and `?walk` to start on foot.

## Use your own textures

The demo comes with free CC0 textures. You can replace them with any PBR textures: a colour map, a normal map, and preferably height and ambient occlusion maps. The steps below keep your files out of git.

You need Python 3 with two packages:

```sh
pip install numpy pillow
```

**1. Put your files in one folder**, for example `examples/forest/downloads/`. Any format that Pillow reads will do, such as PNG, JPG or TGA. The textures must tile. Square ones work best.

**2. Copy `textures_cc0.json` to `my-textures.json`** and change the entries to your files. All ten must be there:

| Group | Entries |
|---|---|
| `ground` | `needles` (under conifers), `leaves` (under other trees), `moss`, `grass` (meadows) |
| `bark` | `oak`, `pine`, `birch`, `spruce`, `beech`, `maple` |

To change only some of them, leave the other entries as they are and download those files from the addresses in their `credit` lines. Poly Haven files are the 2K JPG versions, renamed to the names in the list. ambientCG files keep their own names.

```json
{
  "folder": "downloads",
  "ground": {
    "grass": { "albedo": "Meadow_BaseColor.png", "normal": "Meadow_Normal.png", "ao": "Meadow_AO.png" }
  },
  "bark": {
    "oak": { "albedo": "Oak_BaseColor.png", "normal": "Oak_Normal.png", "height": "Oak_Height.png", "green": "down" }
  }
}
```

This example is shortened. `folder` is relative to the JSON file.

| Setting | Meaning |
|---|---|
| `albedo` | Colour map. Required |
| `normal` | Normal map. Required |
| `height` | Height map, white is high. Bark needs this or `ao` |
| `ao` | Ambient occlusion. For the ground it darkens the gaps between leaves and stones |
| `green` | Direction of the green channel of the normal map: `up` (OpenGL, Unity), `down` (DirectX, Unreal), or `auto`. The default, `auto`, works it out from the picture and stops with an error if it cannot tell |
| `saturation` | 1 keeps the colours, 0 makes them grey |
| `tint` | Multiplies red, green and blue, for example `[1.1, 1, 0.9]` for warmer and `[0.8, 0.8, 0.8]` for darker |
| `even` | 0 to 1. Removes large light and dark areas, which show as a repeating pattern from the air. The default is 0.75 for the ground and 0 for bark |
| `repeat` | Bark only. 2 makes the pattern half as large |
| `credit` | Free text, copied to `textures.json` |

**3. Pack them:**

```sh
cd examples/forest
python prepare_textures.py my-textures.json --out my-textures
```

This writes 26 WebP files and `textures.json`. Use `--size 1024` for smaller files; the default is 2048.

**4. Start the demo with them:**

```sh
node forest.mjs --textures=my-textures
```

Git ignores `downloads/`, `my-textures/` and `my-textures.json`.

### If it looks wrong

- **Bumps look like dents:** set `green` to the other direction.
- **The ground shows a grid from the air:** raise `even`, or choose a texture without large features.
- **The ground is too bright or too dark:** change `tint`. Aim for the brightness of the supplied textures.
- **Bark is too coarse or too fine:** change `repeat`.
- **The picture is stretched:** the texture was not square. Crop it first.

Ground textures are laid twice, at 3 m and at 4.8 m, and mixed in patches. Both sizes fit a whole number of times into a 192 m ground tile. If you change them in `layer()` in `forest_page.js`, keep that true or seams will show.

Grass blades and distant meadows take their colour from the average of your `grass` texture, so they match it without further changes.

### Before you publish

Check the licence of your textures. Many shops, including Fab, let you use textures in a project but do not let you give away the files. A public repository gives them away.

## Film it

Film mode plays a planned camera move with no panel on screen. It adds sunbeams, and you can choose the position of the sun. Three examples:

```
?film=fly&x=-3218&z=2513&deg=18&len=2200&sec=110&sun=110,24&beams=0&fill=1.3&exposure=1.35&pan=9&bias=0.72
?film=walk&x=1132&z=-900&deg=55&len=112&sec=80&sun=325,24&beams=.2&fill=1.4&exposure=1.3&pan=24
?film=walk&x=1970&z=707&deg=262&len=160&sec=110&sun=300,36&beams=.6&fill=1.4&exposure=1.3&bias=0.78
```

Add one to the address, wait until the first picture appears, then run `film.run()` in the browser console. `film.still(20)` shows the picture at 20 seconds.

| Setting | Meaning |
|---|---|
| `film` | `fly` over the trees, or `walk`, which steers around trunks and bushes |
| `x`, `z`, `deg` | Start and heading. 0 looks along -z, 90 along +x |
| `len`, `sec` | Metres and seconds |
| `sun` | Heading and height of the sun in degrees. Low sun is warmer. Also works without `film` |
| `beams` | Strength of the sunbeams. 0 is faster |
| `fill` | Brightness of the shade |
| `exposure`, `pan`, `pitch`, `fov`, `clear` | Brightness, degrees of looking from side to side, tilt, field of view, metres above the trees |
| `bias` | Tree detail. Lower is faster |
| `scale` | 1.4 draws at 1.4 times the size of the window, then scales down. Sharper and slower |

## Rebuild the tree meshes

`trees/` holds the simplified bark and branches. Rebuild them when TreeGen changes how it grows these trees, or to use another seed. You need a copy of [decimate](https://github.com/pjbaron/decimate) and `pip install numpy scipy`.

```sh
cd examples/forest
node export_wood.mjs "English Oak" 7 trees/oak
python decimate_wood.py trees/oak --decimate ../../../decimate
```

| Folder | Species | Seed |
|---|---|---|
| `oak` | English Oak | 7 |
| `pine` | Scots Pine | 7 |
| `silver_birch` | Silver Birch | 11 |
| `norway_spruce` | Norway Spruce | 11 |
| `european_beech` | European Beech | 11 |
| `red_maple` | Red Maple | 11 |

## Check it

```sh
node examples/forest/forest.mjs --check
```

This uses Chrome. To use another Chromium, set `CHROME` to its path. It compares each frame before and after the tiers change and reports the largest change in any 16 pixel block, with and without the cross-fade. It also writes pictures to `examples/forest/out/`. `--part=pops`, `bare`, `shots` or `timing` runs one part.

## Files

| File | Content |
|---|---|
| `forest.mjs` | Server, bundler and check |
| `forest_page.js` | Scene, tiers, shadows, ground, streaming and controls |
| `forest_world.js` | Terrain, species regions, meadows, plant positions and flight path |
| `sky.js` | Sky, clouds, cloud shadows and haze |
| `grass.js` | Grass blades and flowers |
| `film.js` | Film mode: camera path, sunbeams and finishing |
| `plants.js` | Bracken and foxglove models |
| `crowns.js` | Distant treetops |
| `tiers.mjs`, `export_wood.mjs`, `decimate_wood.py` | Tree tiers |
| `prepare_textures.py`, `textures_cc0.json` | Texture packing |

## Credits

The code and meshes are under the [MIT License](../LICENSE) of this repository. The textures are [CC0](https://creativecommons.org/publicdomain/zero/1.0/), from [Poly Haven](https://polyhaven.com) and [ambientCG](https://ambientcg.com). `textures/textures.json` names the source of each one. No free scans of birch and beech bark were found there, so those two use similar pale barks.
