import * as T from 'three'
import { bakeImpostor, createImpostor, createMeshLOD, createTree } from '../../src/index.js'
import { lights } from '../../editor/studio.js'
import { factorFor, foliageTier, tierPercents, tierThresholds } from './tiers.mjs'
import {
  CHUNK,
  canopyPath,
  chunkTrees,
  chunkUndergrowth,
  cover,
  ground,
  hash,
  pathSlope,
  pathX,
  perlin,
  speciesAt,
} from './forest_world.js'
import { CLOUD_PERIOD, cloudPars, createSky, hazeFragment, skyUniforms } from './sky.js'
import { GRASS, createGrass } from './grass.js'
import { PLANTS, paintLeaf, plantMaterial } from './plants.js'
import { createFinish, planPath } from './film.js'
import { CROWNS, CROWN_FADE, crownMaterial, crownMesh } from './crowns.js'

const q = new URLSearchParams(location.search),
  checking = q.has('check')
const dirs = SPECIES // injected by forest.mjs
// Trees stand out to VIEW metres and dither out over the last EDGE metres into a canopy surface, which runs to FAR.
const VIEW = +(q.get('view') ?? 1200),
  EDGE = 200,
  FAR = 7000,
  CAP = 4096,
  FARCAP = 40000,
  HYSTERESIS = 1.08
const IMPOSTOR_BELOW = 6.5 // percent of viewport height
const $ = (id) => document.getElementById(id)
const state = {
  set: 'ten',
  fade: true,
  tint: false,
  bare: false,
  shadows: true,
  grass: true,
  run: true,
  walk: false,
  speed: 16,
  clear: 3,
  bias: 0.8,
  fadeTime: 0.6,
  wind: 0.35,
  s: 0,
  time: 0,
  yaw: 0,
  pitch: -0.17,
}

const renderer = new T.WebGLRenderer({
  antialias: true,
  preserveDrawingBuffer: checking,
  powerPreference: 'high-performance',
})
document.body.prepend(renderer.domElement)
const scene = new T.Scene()
const { sun: sunLamp } = lights(scene)
const camera = new T.PerspectiveCamera(50, 1, 0.4, FAR * 1.1)
// ?sun=heading,height in degrees. A heading of 0 is along -z. Low sun is warmer.
const sunward = new T.Vector3(-6, 10, 5).normalize()
let sunColour = [1.12, 1.05, 0.93]
if (q.has('sun')) {
  const [heading, height] = q
    .get('sun')
    .split(',')
    .map((v) => (+v * Math.PI) / 180)
  if (!(height > 0.17 && height < 1.57))
    throw Error('sun needs a heading and a height from 10 to 89 degrees')
  sunward.set(
    Math.sin(heading) * Math.cos(height),
    Math.sin(height),
    -Math.cos(heading) * Math.cos(height),
  )
  sunLamp.position.copy(sunward).multiplyScalar(12)
  const low = Math.max(0, Math.min(1, (0.85 - height) / 0.6))
  sunColour = [1.12 + 0.3 * low, 1.05 + 0.02 * low, 0.93 - 0.25 * low]
}
// ?fill=1.5 makes the shade 1.5 times as bright.
const skyGlsl = `vec3(${[0.23, 0.28, 0.35].map((v) => (v * +(q.get('fill') ?? 1)).toFixed(3)).join(', ')})`
const SUN_TINT = [1.12, 1.05, 0.93].map((v, i) => sunColour[i] / v)
const sunGlsl = `vec3(${sunColour.map((v) => v.toFixed(3)).join(', ')})`
const sky = createSky(FAR * 0.9, sunward),
  haze = hazeFragment(camera.near, camera.far)
scene.add(sky)
const uTint = { value: 0 },
  uBare = { value: 0 }
renderer.toneMapping = T.ACESFilmicToneMapping
renderer.toneMappingExposure = 0.95

// Sun shadows reach SHADOW metres. The sun and the trees stand still, so the map is redrawn only after
// the camera has moved SHADOW_STEP metres. Each tree always casts from the same tier, so its shadow cannot pop.
const SHADOW = 100,
  SHADOW_STEP = 8,
  SHADOW_HALF = 108,
  SHADOW_SIZE = 2048,
  SHADOW_DEPTH = 420,
  CASTER = 9
const shadowTarget = new T.WebGLRenderTarget(SHADOW_SIZE, SHADOW_SIZE, {
  depthTexture: new T.DepthTexture(SHADOW_SIZE, SHADOW_SIZE, T.FloatType),
})
shadowTarget.depthTexture.compareFunction = T.LessEqualCompare
shadowTarget.depthTexture.minFilter = shadowTarget.depthTexture.magFilter = T.LinearFilter
const shadowScene = new T.Scene(),
  shadowCamera = new T.OrthographicCamera(
    -SHADOW_HALF,
    SHADOW_HALF,
    SHADOW_HALF,
    -SHADOW_HALF,
    0,
    SHADOW_DEPTH,
  )
const lightUniforms = {
  ...skyUniforms,
  uShadowMap: { value: shadowTarget.depthTexture },
  uShadowMatrix: { value: new T.Matrix4() },
  uShadowOn: { value: 1 },
  uSun: { value: sunward },
}
const lightPars = `
uniform highp sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform float uShadowOn;
uniform vec3 uSun;
${cloudPars}
// Fraction of sunlight at a point. soft is used past the end of the shadow map.
float sunAt(vec3 world, float away, float soft) {
  float blend = 1. - uShadowOn * (1. - smoothstep(${(SHADOW * 0.75).toFixed(1)}, ${SHADOW.toFixed(1)}, away));
  if (blend >= 1.) return soft;
  vec3 c = (uShadowMatrix * vec4(world + uSun * .45, 1.)).xyz;
  float lit = 0.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) lit += texture(uShadowMap, vec3(c.xy + vec2(x, y) * ${(1.6 / 2048).toFixed(7)}, c.z));
  return mix(lit / 9., soft, blend);
}
// Shaded parts keep the light of the sky, which is bluer than the sun.
vec3 lightColour(float sun, float open) { return mix(${skyGlsl}, ${sunGlsl}, sun) * open; }
`

// aLod = fade, tier, shade. fade 0..1: arriving, keeps noise < fade. fade 2..3: leaving, keeps noise >= fade - 2.
// The two patterns are complementary, so together they cover each pixel once.
// Lighting that works the same on meshes and impostors: the crown is an ellipsoid (centre, radii). Its inside and the
// lower parts of a closed forest get little sky, and past the shadow map the side away from the sun is shaded.
const crownLight = `
// Bright on top and dark towards the rim, where neighbouring crowns meet.
float crownOpen(vec3 q, float height) { return mix(1., mix(.5, 1., smoothstep(.3, 1., length(q))) * mix(.27, 1., smoothstep(-.5, .75, q.y)), 1. - uBare); }
float crownSun(float facing, float height) { return mix(smoothstep(-.75, .7, facing) * mix(.25, 1., smoothstep(.25, .8, height)), .8, uBare); }
vec3 treeTint(float shade) { return shade * shade * mix(vec3(1.13, 1., .74), vec3(.84, .98, 1.02), fract(shade * 97.)); }
`
function lodMaterial(material, crown, impostor = null) {
  const before = material.onBeforeCompile,
    key = material.customProgramCacheKey
  material.onBeforeCompile = function (shader, r) {
    before.call(this, shader, r)
    Object.assign(shader.uniforms, lightUniforms, {
      uTint,
      uBare,
      uCrown: { value: crown.centre },
      uCrownSize: { value: crown.size },
      uTall: { value: crown.height },
      uLitter: { value: crown.litter },
    })
    if (!shader.fragmentShader.includes('#include <tonemapping_fragment>'))
      throw Error('Unexpected shader layout')
    if (
      !/void main\(\)\s*\{/.test(shader.vertexShader) ||
      !shader.fragmentShader.includes('#include <fog_fragment>')
    )
      throw Error('Unexpected shader layout')
    shader.vertexShader = shader.vertexShader.replace(
      /void main\(\)\s*\{/,
      'attribute vec3 aLod;\nflat varying vec3 vLod, vBase;\nvoid main() {\n vLod = aLod; vBase = (modelMatrix * instanceMatrix * vec4(0., 0., 0., 1.)).xyz;\n',
    )
    if (impostor)
      Object.assign(shader.uniforms, {
        uCard: { value: impostor.center },
        uCardRadius: { value: impostor.radius },
      })
    else {
      if (!shader.vertexShader.includes('#include <project_vertex>'))
        throw Error('Unexpected shader layout')
      shader.vertexShader = shader.vertexShader
        .replace(
          'attribute vec3 aLod;',
          'attribute vec3 aLod;\nuniform vec3 uCrown, uCrownSize;\nvarying vec3 vWorld, vCrown;\nvarying float vTall, vAway;',
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
  mat4 place = modelMatrix * instanceMatrix;
  vWorld = (place * vec4(transformed, 1.)).xyz;
  vCrown = mat3(place) * (transformed - uCrown) / length(place[1].xyz) / uCrownSize;
  vTall = transformed.y;
  vAway = length(mvPosition.xyz);`,
        )
    }
    shader.fragmentShader = shader.fragmentShader
      .replace(
        /void main\(\)\s*\{/,
        `flat varying vec3 vLod, vBase;
uniform float uTint, uTall, uBare, uLitter;
uniform vec3 uCrown, uCrownSize;
${impostor ? 'uniform vec3 uCard;\nuniform float uCardRadius;' : 'varying vec3 vWorld, vCrown;\nvarying float vTall, vAway;'}
${lightPars}${crownLight}
void main() {
  float lodNoise = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(.06711056, .00583715))));
  if (vLod.x < 1. ? lodNoise >= vLod.x : vLod.x >= 2. && lodNoise < vLod.x - 2.) discard;
`,
      )
      .replace(
        '#include <tonemapping_fragment>',
        (impostor
          ? `
  vec3 at = uCard + uCardRadius * (point + ray * (depthSum / coverage)), crownAt = (at - uCrown) / uCrownSize;
  float tall = at.y / uTall, sun = crownSun(dot(rotation * crownAt, (viewMatrix * vec4(uSun, 0.)).xyz), tall);`
          : `
  vec3 crownAt = vCrown;
  float tall = vTall / uTall, sun = sunAt(vWorld, vAway, crownSun(dot(crownAt, uSun), tall));
  float lit = dot(gl_FragColor.rgb, vec3(.2126, .7152, .0722));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(.34, .23, .13) * (.35 + 3. * lit), uLitter * (1. - smoothstep(.02, .4, vTall + .25 * sin(vWorld.x * 9. + 2. * sin(vWorld.z * 7.)) * sin(vWorld.z * 11.) - lit)));`) +
          `
  gl_FragColor.rgb *= lightColour(sun * cloudLight(vBase, uSun), crownOpen(crownAt, tall)) * treeTint(vLod.z);
  gl_FragColor.rgb = mix(vec3(dot(gl_FragColor.rgb, vec3(.2126, .7152, .0722))), gl_FragColor.rgb, .72);
#include <tonemapping_fragment>`,
      )
      .replace(
        '#include <fog_fragment>',
        `
  // The generator's leaf shading gives NaN on a few far fragments, which would show as black dots.
  if (any(isnan(gl_FragColor.rgb))) discard;
  if (uTint > 0.) gl_FragColor.rgb = mix(gl_FragColor.rgb, dot(gl_FragColor.rgb, vec3(.9)) * (.35 + 1.3 * clamp(abs(fract(vLod.y * .37 + vec3(0., .67, .33)) * 6. - 3.) - 1., 0., 1.)), .8);
${haze}`,
      )
  }
  material.customProgramCacheKey = function () {
    return key.call(this) + '-lodfade' + (impostor ? '-card' : '')
  }
  material.needsUpdate = true
  return material
}

// One batch = one tier of one species. Bark and leaves share the same instance buffers.
function batch(parts, materials, cap = CAP) {
  const matrix = new T.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(
    T.DynamicDrawUsage,
  )
  const lod = new T.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(T.DynamicDrawUsage)
  const meshes = parts.map((source, i) => {
    const g = new T.BufferGeometry()
    for (const [k, a] of Object.entries(source.attributes)) g.setAttribute(k, a)
    g.setIndex(source.index)
    g.setAttribute('aLod', lod)
    const m = new T.InstancedMesh(g, materials[i], 1)
    m.instanceMatrix = matrix
    m.frustumCulled = false
    m.count = 0
    scene.add(m)
    return m
  })
  const made = {
    matrix,
    lod,
    meshes,
    cap,
    count: 0,
    triangles: parts.reduce((n, g) => n + g.index.count / 3, 0),
  }
  batches.add(made)
  return made
}
const bin = async (f, C) => {
  const r = await fetch(f)
  if (!r.ok) throw Error('Missing ' + f)
  return new C(await r.arrayBuffer())
}
async function woodTier(dir, attributes, t) {
  const g = new T.BufferGeometry()
  await Promise.all(
    attributes.map(async ({ name, size }) =>
      g.setAttribute(
        name,
        new T.BufferAttribute(await bin(`/trees/${dir}/t${t}_${name}.f32`, Float32Array), size),
      ),
    ),
  )
  g.setIndex(new T.BufferAttribute(await bin(`/trees/${dir}/t${t}_index.u32`, Uint32Array), 1))
  return g
}
// Photo textures packed by prepare_textures.py.
const loader = new T.TextureLoader()
async function photo(name, colour) {
  const t = await loader.loadAsync('/textures/' + name).catch(() => {
    throw Error('Missing textures/' + name + '. Run prepare_textures.py')
  })
  if (colour) t.colorSpace = T.SRGBColorSpace
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.anisotropy = 8
  return t
}
const PHOTO_BARK = {
  oak: 'oak',
  pine: 'pine',
  silver_birch: 'birch',
  norway_spruce: 'spruce',
  european_beech: 'beech',
  red_maple: 'maple',
}
// Means and settings written with the textures.
let textureInfo
async function loadTextureInfo() {
  const r = await fetch('/textures/textures.json')
  if (!r.ok) throw Error('Missing textures.json in the texture folder. Run prepare_textures.py')
  textureInfo = await r.json()
}
async function photoBark(tree, name) {
  const [map, normal, orm] = await Promise.all([
    photo(`bark_${name}_albedo.webp`, true),
    photo(`bark_${name}_normal.webp`),
    photo(`bark_${name}_orm.webp`),
  ])
  for (const t of [map, normal, orm]) t.repeat.setScalar(textureInfo.bark[name].repeat)
  Object.assign(tree.children[0].material, {
    map,
    normalMap: normal,
    aoMap: orm,
    roughnessMap: orm,
    metalnessMap: orm,
  })
}
const CONIFER = new Set(['pine', 'norway_spruce'])
const species = []
const batches = new Set()
// Mean lit colour of the upper half of a tree seen from just above, in linear light. Colours the distant canopy.
function meanColour(tree) {
  const target = new T.WebGLRenderTarget(96, 96),
    stage = new T.Scene(),
    d = new Uint8Array(96 * 96 * 4)
  lights(stage)
  const b = tree.bounds,
    c = b.getCenter(new T.Vector3()),
    r = b.getSize(new T.Vector3()).length() / 2
  const cam = new T.OrthographicCamera(-r, r, r, -r, 0.1, 200)
  cam.position.set(c.x, c.y + 30, c.z + 80)
  cam.lookAt(c)
  stage.add(tree)
  renderer.setRenderTarget(target)
  renderer.setClearColor(0, 0)
  renderer.clear()
  renderer.render(stage, cam)
  renderer.readRenderTargetPixels(target, 0, 0, 96, 96, d)
  renderer.setRenderTarget(null)
  stage.remove(tree)
  target.dispose()
  const sum = [0, 0, 0]
  let n = 0
  for (let i = d.length / 2; i < d.length; i += 4)
    if (d[i + 3] > 200) {
      n++
      for (let k = 0; k < 3; k++) sum[k] += d[i + k] / 255
    }
  if (!n) throw Error('Nothing drawn for ' + tree.name)
  return sum.map((v) => v / n)
}
// The generator's red maple is in autumn colours. Everything here is in summer leaf.
const LEAVES = {
  red_maple: { leaf: '#466f2c', tips: '#a3b95a' },
  silver_birch: { leaf: '#5f8a38', tips: '#b9c96c' },
  norway_spruce: { leaf: '#3a6a40', tips: '#8db052' },
}
// Shadow casters: position and leaf cut-out only.
const CASTERS = 4096
const castersOf = (tree, tier) =>
  tier.meshes.map((m, i) => {
    const g = new T.BufferGeometry()
    g.setAttribute('position', m.geometry.attributes.position)
    g.setAttribute('uv', m.geometry.attributes.uv)
    g.setIndex(m.geometry.index)
    const c = new T.InstancedMesh(
      g,
      new T.MeshBasicMaterial({
        side: T.DoubleSide,
        colorWrite: false,
        ...(i && { map: tree.maps.leaf.albedo, alphaTest: 0.43 }),
      }),
      CASTERS,
    )
    c.frustumCulled = false
    c.count = 0
    shadowScene.add(c)
    return c
  })
async function loadSpecies(dir) {
  const src = await (await fetch(`/trees/${dir}/source.json`)).json()
  const tree = createTree({ ...src.recipe, ...LEAVES[dir], resolution: CONIFER.has(dir) ? 2048 : 1024 }) // needles are thin
  await photoBark(tree, PHOTO_BARK[dir])
  // The crown spans the leaves, ignoring stray tips.
  const lp = tree.children[1].geometry.attributes.position,
    ys = [],
    rs = []
  for (let i = 0; i < lp.count; i += 7) {
    ys.push(lp.getY(i))
    rs.push(Math.hypot(lp.getX(i), lp.getZ(i)))
  }
  ys.sort((a, b) => a - b)
  rs.sort((a, b) => a - b)
  const low = ys[Math.floor(ys.length * 0.03)],
    high = ys[Math.floor(ys.length * 0.995)],
    wide = rs[Math.floor(rs.length * 0.95)]
  const crown = {
    centre: new T.Vector3(0, (low + high) / 2, 0),
    size: new T.Vector3(wide, (high - low) / 2, wide),
    height: high,
    litter: 0.75,
  }
  // Radius of the trunk where it meets the ground.
  const wp = tree.children[0].geometry.attributes.position,
    feet = []
  for (let i = 0; i < wp.count; i++)
    if (wp.getY(i) > 0 && wp.getY(i) < 0.35) feet.push(Math.hypot(wp.getX(i), wp.getZ(i)))
  if (!feet.length) throw Error('No trunk at the ground: ' + dir)
  const foot = feet.sort((a, b) => a - b)[Math.floor(feet.length * 0.6)]
  // Bake and sample before the materials need per-instance data.
  const colour = meanColour(tree)
  const farBatch = () => {
    const atlas = bakeImpostor(renderer, tree, { system: 'depth', grid: 7, tile: 128, supersample: 2 })
    const card = createImpostor(atlas, { matrices: new Float32Array(16) })
    tree.bindImpostorWind(card)
    return batch([card.geometry], [lodMaterial(card.material, crown, atlas)], FARCAP)
  }
  const far = farBatch()
  // The same tree without leaves, for the bare view.
  const leaves = tree.children[1]
  tree.remove(leaves)
  const farBare = farBatch()
  tree.add(leaves)
  const materials = tree.children.map((m) => lodMaterial(m.material, crown))
  const geometry = (lod) => lod.children.map((m) => m.geometry)
  const full = batch(geometry(tree), materials)
  const ten = [full],
    six = [full]
  const woods = await Promise.all(src.tiers.map((t) => woodTier(dir, src.attributes, t.tier)))
  src.tiers.forEach((t, i) =>
    ten.push(batch([woods[i], geometry(foliageTier(tree, t.factor))[1]], materials)),
  )
  for (const p of tierPercents(6, src.tiers.at(-1).percent).slice(1))
    six.push(batch(geometry(createMeshLOD(tree, factorFor(tree, p))), materials))
  const casters = castersOf(tree, ten[CASTER])
  ten.push(far)
  six.push(far)
  const switches = (n) => [...tierThresholds(tree, n), IMPOSTOR_BELOW]
  const b = tree.bounds,
    height = b.max.y - b.min.y
  species.push({
    name: src.recipe.species,
    colour,
    farBare,
    casters,
    wide,
    foot,
    crownY: crown.centre.y,
    crownHalf: crown.size.y,
    view: VIEW,
    edge: EDGE,
    tree,
    height,
    top: b.max.y,
    centre: (b.max.y + b.min.y) / 2,
    radius: Math.hypot(Math.max(-b.min.x, b.max.x), Math.max(-b.min.z, b.max.z), height / 2),
    sets: {
      ten: { tiers: ten, below: switches(ten.length - 1) },
      six: { tiers: six, below: switches(six.length - 1) },
    },
  })
}

// Plants under and beside the trees. They have the generator's own tiers and dissolve at view metres.
const UNDERGROWTH = {
  hazel: { recipe: { species: 'Common Hazel', seed: 3 }, view: 420 },
  dogwood: { recipe: { species: 'Common Dogwood', seed: 3, tips: '#7f9a4c' }, view: 420 },
  bracken: { model: 'bracken', seed: 1, view: 180 },
  brackenB: { model: 'bracken', seed: 2, view: 180 },
  brackenC: { model: 'bracken', seed: 3, view: 180 },
  foxglove: { model: 'foxglove', seed: 1, view: 130 },
  foxgloveB: { model: 'foxglove', seed: 4, view: 130 },
}
const kinds = {}
const paints = {}
const SMALL_TIERS = [13, 4.5, 1.7] // percent of viewport height
function loadUndergrowth(name) {
  const { recipe, view, model, seed } = UNDERGROWTH[name]
  let tree,
    tiers,
    set,
    casters,
    bounds,
    farBare = null
  if (model) {
    const shapes = [0, 1, 2, 3].map((t) => PLANTS[model](t, seed)),
      look = plantMaterial((paints[model] ??= paintLeaf(createTree, model)))
    shapes[0].computeBoundingBox()
    bounds = shapes[0].boundingBox
    tree = look
    tiers = (materials) => shapes.map((g) => batch([g], materials))
  } else {
    tree = createTree({ ...recipe, resolution: 512 })
    bounds = tree.bounds
  }
  const size = bounds.getSize(new T.Vector3()),
    wide = Math.max(size.x, size.z) / 2
  const crown = {
    centre: bounds.getCenter(new T.Vector3()),
    size: new T.Vector3(wide, size.y * (model ? 0.9 : 0.5), wide),
    height: bounds.max.y,
    litter: 0,
  }
  if (model) {
    const all = tiers([lodMaterial(tree.material, crown)])
    set = { tiers: all, below: SMALL_TIERS }
    casters = castersOf(null, all[2])
  } else {
    const farBatch = () => {
      const atlas = bakeImpostor(renderer, tree, { system: 'depth', grid: 7, tile: 96, supersample: 2 }),
        card = createImpostor(atlas, { matrices: new Float32Array(16) })
      tree.bindImpostorWind(card)
      return batch([card.geometry], [lodMaterial(card.material, crown, atlas)])
    }
    const far = farBatch(),
      leaves = tree.children[1]
    tree.remove(leaves)
    farBare = farBatch()
    tree.add(leaves)
    const materials = tree.children.map((m) => lodMaterial(m.material, crown)),
      geometry = (lod) => lod.children.map((m) => m.geometry)
    const all = [100, 45, 20, 9].map((p) =>
      batch(geometry(p === 100 ? tree : createMeshLOD(tree, factorFor(tree, p))), materials),
    )
    set = { tiers: [...all, far], below: [60, 30, 15, 7] }
    casters = castersOf(tree, all.at(-1))
  }
  kinds[name] = species.length
  species.push({
    name,
    small: true,
    flat: !!model,
    view,
    edge: view * 0.2,
    farBare,
    casters,
    wide,
    foot: 0,
    crownY: crown.centre.y,
    crownHalf: crown.size.y,
    tree,
    height: size.y,
    top: bounds.max.y,
    centre: crown.centre.y,
    radius: Math.hypot(wide * 1.42, size.y / 2),
    sets: { ten: set, six: set },
  })
}

// Terrain chunks and trees
const chunks = new Map(),
  chunkKey = (x, z) => x + ',' + z
const treesOf = (cx, cz) => {
  const k = chunkKey(cx, cz)
  let c = chunks.get(k)
  if (!c)
    chunks.set(
      k,
      (c = {
        cx,
        cz,
        trees: chunkTrees(cx, cz, species, dirs.length),
        y: ground((cx + 0.5) * CHUNK, (cz + 0.5) * CHUNK),
      }),
    )
  return c
}
function* treesNear(x, z, r) {
  for (let cz = Math.floor((z - r) / CHUNK); cz <= Math.floor((z + r) / CHUNK); cz++)
    for (let cx = Math.floor((x - r) / CHUNK); cx <= Math.floor((x + r) / CHUNK); cx++)
      yield* treesOf(cx, cz).trees
}
function* bushesNear(x, z, r) {
  for (let cz = Math.floor((z - r) / CHUNK); cz <= Math.floor((z + r) / CHUNK); cz++)
    for (let cx = Math.floor((x - r) / CHUNK); cx <= Math.floor((x + r) / CHUNK); cx++)
      yield* undergrowth.get(chunkKey(cx, cz)).trees
}
// Ground tiles lie under the trees. Canopy tiles are the distant forest: a surface at tree-top height.
let MEADOW // the grass texture as seen from far off
const CANOPY_LIGHT = 0.62 // crown shading, averaged over a closed canopy
const NEAR_TILE = 192,
  FAR_TILE = 768
const soil = new T.MeshStandardMaterial({ vertexColors: true, roughness: 1 })
// Vertex colour of the soil: brightness, share of conifers, moss, openness of the sky.
// Both texture scales repeat a whole number of times per tile, so they join across tiles and origin jumps.
const groundMaps = {}
const loadGround = () =>
  Promise.all(
    ['needles', 'leaves', 'moss', 'grass'].flatMap((n) =>
      [
        ['albedo.webp', true, 'Colour'],
        ['normal.webp', false, 'Normal'],
      ].map(async ([file, colour, kind]) => {
        groundMaps[n + kind] = { value: await photo(`ground_${n}_${file}`, colour) }
      }),
    ),
  )
soil.onBeforeCompile = (shader) => {
  Object.assign(shader.uniforms, lightUniforms, groundMaps)
  shader.vertexShader = shader.vertexShader
    .replace(
      'void main() {',
      'varying vec3 vWorld;\nvarying float vAway;\nvarying vec2 vTile;\nvoid main() {',
    )
    .replace(
      '#include <project_vertex>',
      '#include <project_vertex>\n vTile = position.xz; vWorld = (modelMatrix * vec4(transformed, 1.)).xyz; vAway = length(mvPosition.xyz);',
    )
  shader.fragmentShader = shader.fragmentShader
    .replace(
      'void main() {',
      `varying vec3 vWorld;
varying float vAway;
varying vec2 vTile;
uniform sampler2D ${['needles', 'leaves', 'moss', 'grass'].flatMap((n) => [n + 'Colour', n + 'Normal']).join(', ')};
${lightPars}
// Each layer is laid twice, at 3 m and turned at 4.8 m, in patches that hide the repeat. Normals come back as a slope in world x and z.
void layer(sampler2D colours, sampler2D normals, float patches, float weight, inout vec3 colour, inout vec2 slope) {
  vec2 a = vec2(vTile.x, -vTile.y) / 3., b = vec2(vTile.y, vTile.x) / 4.8;
  colour += weight * mix(texture2D(colours, a).rgb, texture2D(colours, b).rgb, patches);
  vec2 n = texture2D(normals, a).xy * 2. - 1., m = texture2D(normals, b).xy * 2. - 1.;
  slope += weight * mix(vec2(n.x, -n.y), vec2(m.y, m.x), patches);
}
void main() {`,
    )
    .replace(
      '#include <color_fragment>',
      `
  // Soft noise around 0, from 100 m down to 2 m. It repeats a whole number of times per tile, too.
  float rough = .3 * (.65 * texture2D(uCloudNoise, vTile / 192.).r + .35 * texture2D(uCloudNoise, vTile.yx / 64.).r - .5);
  float patches = smoothstep(.35, .65, .5 + 2.5 * (texture2D(uCloudNoise, vTile / 48. + .4).r - .5));
  float moss = smoothstep(.35, .65, vColor.b + 3. * rough);
  vec3 photo = vec3(0.); vec2 slope = vec2(0.);
  float grass = smoothstep(.4, .8, vColor.a + .8 * rough), wood = 1. - grass;
  layer(needlesColour, needlesNormal, patches, wood * (1. - moss) * vColor.g, photo, slope);
  layer(leavesColour, leavesNormal, patches, wood * (1. - moss) * (1. - vColor.g), photo, slope);
  layer(grassColour, grassNormal, patches, grass, photo, slope);
  photo *= mix(vec3(1.), mix(vec3(.72, .9, .75), vec3(1.12, 1.02, .85), clamp(.5 + 2.5 * rough + 1.5 * (vColor.b - .3), 0., 1.)), grass);   // lush and dry parts of the meadow
  layer(mossColour, mossNormal, patches, wood * moss, photo, slope);
  diffuseColor.rgb = mix(vec3(dot(photo, vec3(.2126, .7152, .0722))), photo, .72) * vColor.r * clamp(1. + mix(4., 1.6, grass) * rough, .55, 1.45);`,
    )
    .replace(
      '#include <normal_fragment_maps>',
      'normal = normalize(normal + 1.2 * (viewMatrix * vec4(slope.x, 0., slope.y, 0.)).xyz);',
    )
    .replace(
      '#include <tonemapping_fragment>',
      '// Alpha of the vertex colour is how open the sky is here.\n gl_FragColor = vec4(gl_FragColor.rgb * lightColour(sunAt(vWorld, vAway, 1.) * cloudLight(vWorld, uSun), .35 + .65 * vColor.a), 1.);\n#include <tonemapping_fragment>',
    )
    .replace('#include <fog_fragment>', haze)
}
const canopy = new T.MeshBasicMaterial({ vertexColors: true })
canopy.onBeforeCompile = (shader) => {
  Object.assign(shader.uniforms, lightUniforms, { uBare })
  shader.vertexShader = shader.vertexShader
    .replace(
      'void main() {',
      'varying float vSunk;\nvarying vec3 vAt, vWorld;\nvarying float vFar;\nvoid main() {',
    )
    .replace(
      '#include <project_vertex>',
      `#include <project_vertex>\n vAt = position; vWorld = (modelMatrix * vec4(position, 1.)).xyz; vFar = length(mvPosition.xyz);\n vSunk = color.a * (1. - smoothstep(${(CROWNS - CROWN_FADE).toFixed(1)}, ${CROWNS.toFixed(1)}, vFar));\n mvPosition = viewMatrix * vec4(vWorld - vec3(0., 6. * vSunk, 0.), 1.); gl_Position = projectionMatrix * mvPosition;
 // In meadows it lies on the near ground. Its depth is moved 2.5% closer there, so it always covers it.
 vec4 closer = projectionMatrix * vec4(mvPosition.xyz * (1. - .025 * (1. - color.a)), 1.); gl_Position.z = closer.z / closer.w * gl_Position.w;`,
    )
  // Same dither as the trees, so a pixel shows either the last trees or the canopy.
  shader.fragmentShader = shader.fragmentShader
    .replace(
      'void main() {',
      `varying vec3 vAt, vWorld;
varying float vFar, vSunk;
uniform float uBare;
uniform vec3 uSun;
${cloudPars}
float cell(vec2 p) { p = mod(p, 96.); return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float lumps(vec2 p) { vec2 i = floor(p), f = p - i; f = f * f * (3. - 2. * f); return mix(mix(cell(i), cell(i + vec2(1., 0.)), f.x), mix(cell(i + vec2(0., 1.)), cell(i + 1.), f.x), f.y); }
void main() {
  float lodNoise = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(.06711056, .00583715))));
  if (lodNoise < (${VIEW.toFixed(1)} - vFar) / ${EDGE.toFixed(1)} || lodNoise >= (${FAR.toFixed(1)} - vFar) / 700.) discard;`,
    )
    .replace(
      '#include <color_fragment>',
      '#include <color_fragment>\n diffuseColor.rgb *= mix(1., .55 + .9 * lumps(vAt.xz / 8.), vColor.a * (1. - smoothstep(1500., 5000., vFar)));\n diffuseColor.rgb *= mix(.25, 1., cloudLight(vWorld, uSun));\n diffuseColor.rgb *= 1. - .5 * vSunk;\n if (uBare > 0.) diffuseColor.rgb = vec3(.13, .115, .085) * (.6 + 1.6 * dot(diffuseColor.rgb, vec3(.33)));',
    )
    .replace('#include <fog_fragment>', haze)
}
const indices = new Map()
function gridIndex(seg) {
  if (!indices.has(seg)) {
    const idx = [],
      n = seg + 1
    for (let j = 0; j < seg; j++)
      for (let i = 0; i < seg; i++) {
        const p = j * n + i
        idx.push(p, p + n, p + 1, p + 1, p + n, p + n + 1)
      }
    indices.set(seg, new T.BufferAttribute(new Uint16Array(idx), 1))
  }
  return indices.get(seg)
}
// Yields after each row, so the work can be spread over several frames.
function* buildTile(tx, tz, size, seg, material, distant) {
  // Heights once, with a one-cell border, then normals from their differences.
  const n = seg + 1,
    w = n + 2,
    step = size / seg,
    h = new Float32Array(w * w)
  for (let j = 0; j < w; j++)
    for (let i = 0; i < w; i++)
      ((h[j * w + i] = ground(tx * size + (i - 1) * step, tz * size + (j - 1) * step)),
        i === w - 1 && (yield))
  const cone = new Uint8Array(distant ? 0 : w * w) // conifers here?
  if (!distant)
    for (let j = 0; j < w; j++) {
      for (let i = 0; i < w; i++)
        cone[j * w + i] = +CONIFER.has(
          dirs[speciesAt(tx * size + (i - 1) * step, tz * size + (j - 1) * step, dirs.length)],
        )
      yield
    }
  const pos = new Float32Array(n * n * 3),
    nor = new Float32Array(n * n * 3),
    col = new Float32Array(n * n * 4),
    v = new T.Vector3()
  for (let j = 0, k = 0, q = 0; j < n; j++, yield)
    for (let i = 0; i < n; i++, k += 3, q += 4) {
      const x = tx * size + i * step,
        z = tz * size + j * step,
        o = (j + 1) * w + i + 1
      v.set(h[o - 1] - h[o + 1], 2 * step, h[o - w] - h[o + w])
        .normalize()
        .toArray(nor, k)
      pos[k] = i * step
      pos[k + 1] = h[o]
      pos[k + 2] = j * step
      if (distant) {
        const p = species[speciesAt(x, z, dirs.length)],
          light = 0.9 * (0.35 + 0.8 * Math.max(0, v.dot(sunward)))
        const trees = cover(x, z)
        pos[k + 1] += p.top * 0.85 * trees
        for (let c = 0; c < 3; c++)
          col[q + c] =
            light * SUN_TINT[c] * (p.colour[c] * CANOPY_LIGHT * trees + MEADOW[c] * (1 - trees))
        col[q + 3] = trees
      } else {
        const conifers = (cone[o - w - 1] + cone[o - w + 1] + cone[o + w - 1] + cone[o + w + 1]) / 4
        col[q] = 0.55 * (1 + 0.45 * perlin(x / 23, z / 23, 71) + 0.3 * perlin(x / 90, z / 90, 72))
        col[q + 1] = conifers
        col[q + 2] = Math.min(1, Math.max(0, 0.3 + 0.6 * perlin(x / 45, z / 45, 70)))
        col[q + 3] = 1 - 0.8 * cover(x, z)
      }
    }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(pos, 3))
  g.setAttribute('normal', new T.BufferAttribute(nor, 3))
  g.setAttribute('color', new T.BufferAttribute(col, 4))
  g.setIndex(gridIndex(seg))
  const mesh = new T.Mesh(g, material)
  if (!distant) mesh.renderOrder = -0.5
  scene.add(mesh)
  return { cx: tx, cz: tz, mesh }
}
// Each layer builds a ring wider than it shows. The ring fills within a time limit per frame, so a row of new
// tiles does not cause a stutter. Anything already inside the shown range is built at once.
const nearTiles = new Map(),
  farTiles = new Map(),
  undergrowth = new Map(),
  crownTiles = new Map()
const CROWN_TILE = 384,
  crownLook = crownMaterial({ sunGlsl, skyGlsl, lightUniforms, haze, from: VIEW, edge: EDGE })
function* buildCrowns(tx, tz) {
  const n = CROWN_TILE / CHUNK,
    trees = []
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      trees.push(...chunkTrees(tx * n + i, tz * n + j, species, dirs.length))
      yield
    }
  const mesh = crownMesh(
    trees,
    species,
    (s) => CONIFER.has(dirs[s]),
    tx * CROWN_TILE,
    tz * CROWN_TILE,
    CROWN_TILE,
    crownLook,
  )
  scene.add(mesh)
  return { cx: tx, cz: tz, mesh }
}
const layers = [
  {
    map: chunks,
    size: CHUNK,
    shown: VIEW + 12,
    margin: 110,
    inner: 0,
    build: function* (x, z) {
      return treesOf(x, z)
    },
  },
  {
    map: undergrowth,
    size: CHUNK,
    shown: 432,
    margin: 70,
    inner: 0,
    build: function* (x, z) {
      return {
        cx: x,
        cz: z,
        trees: chunkUndergrowth(x, z, species, kinds),
        y: ground((x + 0.5) * CHUNK, (z + 0.5) * CHUNK),
      }
    },
  },
  {
    map: nearTiles,
    size: NEAR_TILE,
    shown: VIEW + 12,
    margin: 200,
    inner: 0,
    build: (x, z) => buildTile(x, z, NEAR_TILE, 48, soil, false),
  },
  {
    map: farTiles,
    size: FAR_TILE,
    shown: FAR,
    margin: 500,
    inner: VIEW - EDGE - 20,
    build: (x, z) => buildTile(x, z, FAR_TILE, 48, canopy, true),
  },
  {
    map: crownTiles,
    size: CROWN_TILE,
    shown: CROWNS,
    margin: 200,
    inner: VIEW - EDGE - 20,
    build: buildCrowns,
  },
]
const BUILD_MS = 1.5
const gap = (c, x, size) => Math.max(c * size - x, 0, x - (c + 1) * size)
const nearest = (cx, cz, x, z, size) => Math.hypot(gap(cx, x, size), gap(cz, z, size))
const farthest = (cx, cz, x, z, size) =>
  Math.hypot(
    Math.max(Math.abs(cx * size - x), Math.abs((cx + 1) * size - x)),
    Math.max(Math.abs(cz * size - z), Math.abs((cz + 1) * size - z)),
  )
const tracing = q.has('trace'),
  built = [],
  spent = { stream: 0, shadow: 0 }
const scanned = { x: Infinity, z: Infinity }
let job = null // the piece being built
function finish(l, cx, cz) {
  const mine = job && job.l === l && job.cx === cx && job.cz === cz,
    steps = mine ? job.steps : l.build(cx, cz)
  if (mine) job = null
  let r
  do r = steps.next()
  while (!r.done)
  l.map.set(chunkKey(cx, cz), r.value)
}
function stream(x, z) {
  if (Math.hypot(x - scanned.x, z - scanned.z) > 10) {
    const jumped = !(Math.hypot(x - scanned.x, z - scanned.z) < 60)
    scanned.x = x
    scanned.z = z
    for (const l of layers) {
      const { map, size } = l,
        reach = l.shown + l.margin,
        n = Math.ceil(reach / size),
        ox = Math.floor(x / size),
        oz = Math.floor(z / size)
      l.queue = []
      for (let cz = oz - n; cz <= oz + n; cz++)
        for (let cx = ox - n; cx <= ox + n; cx++) {
          const d = nearest(cx, cz, x, z, size)
          if (
            d > reach ||
            farthest(cx, cz, x, z, size) < l.inner ||
            map.has(chunkKey(cx, cz)) ||
            (d >= l.shown + 12 && !jumped && job && job.l === l && job.cx === cx && job.cz === cz)
          )
            continue
          if (jumped || d < l.shown + 12) {
            if (tracing) built.push('NOW' + l.size)
            finish(l, cx, cz)
          } else l.queue.push([d, cx, cz])
        }
      l.queue.sort((a, b) => b[0] - a[0])
      for (const [k, c] of map)
        if (
          nearest(c.cx, c.cz, x, z, size) > reach + size ||
          farthest(c.cx, c.cz, x, z, size) < l.inner - size
        ) {
          if (c.mesh) {
            scene.remove(c.mesh)
            c.mesh.geometry.dispose()
          }
          map.delete(k)
        }
    }
  }
  // The layer whose next piece will be seen soonest goes first.
  const end = performance.now() + BUILD_MS
  while (performance.now() < end) {
    if (!job) {
      let next = null,
        slack = Infinity
      for (const l of layers) {
        while (l.queue.length && l.map.has(chunkKey(l.queue.at(-1)[1], l.queue.at(-1)[2]))) l.queue.pop()
        if (l.queue.length && l.queue.at(-1)[0] - l.shown < slack) {
          slack = l.queue.at(-1)[0] - l.shown
          next = l
        }
      }
      if (!next) break
      const [, cx, cz] = next.queue.pop()
      job = { l: next, cx, cz, steps: next.build(cx, cz) }
      if (tracing) built.push(next.size)
    }
    const r = job.steps.next()
    if (r.done) {
      job.l.map.set(chunkKey(job.cx, job.cz), r.value)
      job = null
    }
  }
}

// Rendering is relative to an origin that jumps every ~8 km, so 32-bit positions never lose precision.
// The jump is a whole number of the wind shader's phase cycles along z.
const REBASE = (430 * Math.PI * 2) / 0.33
const eye = { x: 0, y: 0, z: 0 }
let originZ = 0,
  heightAt
const EXPOSURE = +(q.get('exposure') ?? 0.95),
  ROOF = +(q.get('adapt') ?? 1)
let film = null,
  picture = null
function moveCamera(dt) {
  const pose = film?.at(state.time)
  if (film) state.time += dt
  else if (state.run) {
    state.s += (state.speed * dt) / Math.hypot(1, pathSlope(state.s))
    state.time += dt
  }
  const s = state.s
  eye.x = pose ? pose.x : pathX(s)
  eye.z = pose ? pose.z : -s
  let clock = performance.now()
  stream(eye.x, eye.z)
  spent.stream += performance.now() - clock
  eye.y = pose ? pose.y : state.walk ? ground(eye.x, eye.z) + 1.8 : heightAt(s) + state.clear
  originZ = Math.round(eye.z / REBASE) * REBASE
  camera.position.set(eye.x, eye.y, eye.z - originZ)
  camera.rotation.set(state.pitch, -Math.atan(pathSlope(s)) + state.yaw, 0, 'YXZ')
  if (pose) camera.rotation.set(pose.pitch, pose.yaw, 0, 'YXZ')
  // Under the canopy the eye adapts, over about a second.
  let roof = 0
  if (state.walk)
    for (const [u, w] of [
      [0, 0],
      [9, 0],
      [-9, 0],
      [0, -9],
      [0, 9],
      [0, -20],
    ])
      roof += cover(eye.x + u, eye.z + w) / 6
  const exposure = EXPOSURE + 2.65 * ROOF * roof * roof
  renderer.toneMappingExposure +=
    (exposure - renderer.toneMappingExposure) * (dt ? Math.min(1, dt * 2.5) : 1)
  const drift = state.time * 7
  skyUniforms.uCloudAt.value.set(drift % CLOUD_PERIOD, (originZ + drift * 0.4) % CLOUD_PERIOD)
  sky.userData.update(renderer, camera.position, dt === 0)
  camera.updateMatrixWorld()
  sky.position.copy(camera.position)
  for (const [map, size] of [
    [nearTiles, NEAR_TILE],
    [farTiles, FAR_TILE],
    [crownTiles, CROWN_TILE],
  ])
    for (const c of map.values()) c.mesh.position.set(c.cx * size, 0, c.cz * size - originZ)
  for (const p of species) p.tree.updateWind(state.time, state.wind)
  uGrassWind.value = state.wind
  clock = performance.now()
  updateShadow()
  spent.shadow += performance.now() - clock
}

// Past the shadow map each tree lays one soft blob on the ground, fading in as the map fades out.
// Near trees also lay a small one round the foot of the trunk (shift = -1): occlusion where trunk and ground meet.
const blobs = (() => {
  const g = new T.PlaneGeometry(2, 2, 4, 4).rotateX(-Math.PI / 2)
  const info = new T.InstancedBufferAttribute(new Float32Array(FARCAP * 4), 4).setUsage(
    T.DynamicDrawUsage,
  ) // x, y, z, strength
  const shape = new T.InstancedBufferAttribute(new Float32Array(FARCAP * 4), 4).setUsage(
    T.DynamicDrawUsage,
  ) // radius, shift along the ground, slope x, slope z
  const geometry = new T.InstancedBufferGeometry()
  geometry.setIndex(g.index)
  geometry.setAttribute('position', g.attributes.position)
  geometry.setAttribute('info', info)
  geometry.setAttribute('shape', shape)
  geometry.instanceCount = 0
  const flat = Math.hypot(sunward.x, sunward.z)
  const mesh = new T.Mesh(
    geometry,
    new T.ShaderMaterial({
      depthWrite: false,
      blending: T.MultiplyBlending,
      premultipliedAlpha: true,
      toneMapped: false,
      uniforms: { away: { value: new T.Vector2(-sunward.x / flat, -sunward.z / flat) } },
      vertexShader: `attribute vec4 info, shape; uniform vec2 away; varying vec2 at; varying float strength, foot;
void main() {
  at = position.xz; strength = info.w;
  // Longer along the sun, by the slant of the light.
  foot = shape.y < 0. ? 1. : 0.;
  vec2 p = foot > 0. ? at * shape.x : away * (at.x * shape.x * ${(1 / sunward.y).toFixed(3)} + shape.y) + vec2(-away.y, away.x) * at.y * shape.x;
  vec4 v = viewMatrix * vec4(info.xyz + vec3(p.x, dot(p, shape.zw), p.y), 1.);
  v.xyz *= foot > 0. ? .988 : .992;   // towards the eye, clear of the ground, without moving on screen
  gl_Position = projectionMatrix * v;
}`,
      fragmentShader: `varying vec2 at; varying float strength, foot;
void main() {
  float r = length(at), near = clamp((1. - r) / .65, 0., 1.);
  gl_FragColor = vec4(foot > .5 ? mix(vec3(1.), vec3(.3, .28, .26), strength * near * near) : mix(vec3(1.), vec3(.4, .46, .55), strength * (1. - smoothstep(.35, 1., r))), 1.);
}`,
    }),
  )
  mesh.frustumCulled = false
  mesh.renderOrder = -0.4 // after the ground and before the trees, so it never darkens a trunk. Not 'transparent': those are always drawn last
  scene.add(mesh)
  return { mesh, info, shape, count: 0 }
})()
const FOOT = 160 // metres
const uGrassWind = { value: 0 },
  uGrassMean = { value: new T.Vector3() },
  grass = createGrass(scene, { mean: uGrassMean, lightUniforms, lightPars, haze, wind: uGrassWind })
const SLANT = Math.hypot(sunward.x, sunward.z) / sunward.y // length of a shadow per metre of height
function putBlob(p, t, d) {
  if (p.flat) return
  if (p.foot && d < FOOT) addBlob(t, 0.04, Math.min(1, (FOOT - d) / 40), p.foot * t.scale * 3.2, -1)
  const strength =
    (state.shadows ? Math.min(1, Math.max(0, (d - SHADOW * 0.75) / (SHADOW * 0.25))) : 1) *
    Math.min(1, (p.view - d) / p.edge) *
    (state.bare ? 0.4 : 1)
  if (strength <= 0) return
  addBlob(t, 0.35, strength, p.wide * t.scale, p.crownY * t.scale * SLANT)
}
function addBlob(t, lift, strength, radius, shift) {
  if (blobs.count === FARCAP) throw Error('More than ' + FARCAP + ' blob shadows')
  t.floor ??= ground(t.x, t.z) // trees are planted a little below it
  t.slopeX ??= (ground(t.x + 4, t.z) - ground(t.x - 4, t.z)) / 8
  t.slopeZ ??= (ground(t.x, t.z + 4) - ground(t.x, t.z - 4)) / 8
  const o = blobs.count++ * 4
  blobs.info.array.set([t.x, t.floor + lift, t.z - originZ, strength], o)
  blobs.shape.array.set([radius, shift, t.slopeX, t.slopeZ], o)
}
const shadowAt = { x: Infinity, z: 0, origin: 0, bare: false },
  basis = new T.Matrix4(),
  inverse = new T.Matrix4(),
  spot = new T.Vector3()
function updateShadow() {
  lightUniforms.uShadowOn.value = +state.shadows
  if (!state.shadows) return
  // Centre the map ahead of the camera, where the view is.
  const turn = camera.rotation.y,
    x = eye.x - Math.sin(turn) * 48,
    z = eye.z - Math.cos(turn) * 48
  if (
    Math.hypot(x - shadowAt.x, z - shadowAt.z) < SHADOW_STEP &&
    shadowAt.origin === originZ &&
    shadowAt.bare === state.bare
  )
    return
  Object.assign(shadowAt, { x, z, origin: originZ, bare: state.bare })
  // Move in whole texels, so a redraw gives the same shadows. Texels are counted from the origin of the world.
  basis.lookAt(sunward, new T.Vector3(), new T.Vector3(0, 1, 0))
  inverse.copy(basis).transpose()
  const texel = (2 * SHADOW_HALF) / SHADOW_SIZE
  spot.set(x, ground(x, z), z).applyMatrix4(inverse)
  spot.x = Math.round(spot.x / texel) * texel
  spot.y = Math.round(spot.y / texel) * texel
  spot.z = Math.round(spot.z)
  const cx = spot.x,
    cy = spot.y
  shadowCamera.position
    .copy(spot)
    .applyMatrix4(basis)
    .addScaledVector(sunward, SHADOW_DEPTH / 2)
  shadowCamera.position.z -= originZ
  shadowCamera.quaternion.setFromRotationMatrix(basis)
  shadowCamera.updateMatrixWorld()
  for (const p of species) p.shadowCount = 0
  for (const t of [...treesNear(x, z, SHADOW_HALF * 1.9), ...bushesNear(x, z, SHADOW_HALF * 1.2)]) {
    const p = species[t.s],
      r = p.radius * t.scale
    if (!p.casters.length) continue
    spot.set(t.x, t.y + p.centre * t.scale, t.z).applyMatrix4(inverse)
    if (Math.abs(spot.x - cx) > SHADOW_HALF + r || Math.abs(spot.y - cy) > SHADOW_HALF + r) continue
    if (p.shadowCount === CASTERS) throw Error('More than ' + CASTERS + ' shadow casters of one species')
    const c = Math.cos(t.yaw) * t.scale,
      s = Math.sin(t.yaw) * t.scale
    for (const m of p.casters)
      m.instanceMatrix.array.set(
        [c, 0, -s, 0, 0, t.scale, 0, 0, s, 0, c, 0, t.x, t.y, t.z - originZ, 1],
        p.shadowCount * 16,
      )
    p.shadowCount++
  }
  for (const p of species)
    p.casters.forEach((m, i) => {
      m.count = p.shadowCount
      m.visible = m.count > 0 && !(i && state.bare)
      m.instanceMatrix.needsUpdate = true
    })
  renderer.setRenderTarget(shadowTarget)
  renderer.clear()
  renderer.render(shadowScene, shadowCamera)
  renderer.setRenderTarget(null)
  lightUniforms.uShadowMatrix.value
    .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
    .multiply(shadowCamera.projectionMatrix)
    .multiply(shadowCamera.matrixWorldInverse)
}

const stats = { drawn: 0, triangles: 0, switches: 0, fading: 0, tiers: [] }
const frustum = new T.Frustum(),
  pv = new T.Matrix4(),
  ball = new T.Sphere()
function put(b, t, fade, tier) {
  if (b.count === b.cap) throw Error('More than ' + b.cap + ' trees in one tier')
  const c = Math.cos(t.yaw) * t.scale,
    s = Math.sin(t.yaw) * t.scale,
    m = b.matrix.array,
    o = b.count * 16
  m[o] = c
  m[o + 1] = 0
  m[o + 2] = -s
  m[o + 3] = 0
  m[o + 4] = 0
  m[o + 5] = t.scale
  m[o + 6] = 0
  m[o + 7] = 0
  m[o + 8] = s
  m[o + 9] = 0
  m[o + 10] = c
  m[o + 11] = 0
  m[o + 12] = t.x
  m[o + 13] = t.y
  m[o + 14] = t.z - originZ
  m[o + 15] = 1
  b.lod.array.set([fade, tier, t.shade], b.count++ * 3)
  stats.triangles += b.triangles
}
let resetTiers = true
function updateTrees(dt) {
  blobs.count = 0
  for (const b of batches) b.count = 0
  Object.assign(stats, {
    drawn: 0,
    triangles: 0,
    switches: 0,
    fading: 0,
    tiers: species[0].sets[state.set].tiers.map(() => 0),
  })
  frustum.setFromProjectionMatrix(
    pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  )
  const zoom = (50 / Math.tan((camera.fov * Math.PI) / 360)) * state.bias
  // With ?trace, forestSkip leaves parts out so their cost can be measured: 'plants', 'bushes'.
  const skip = (tracing && globalThis.forestSkip) || ''
  for (const set of [chunks, undergrowth])
    for (const c of set.values()) {
      // Whole chunks out of view cost one test. Their trees pick a tier afresh when they return, unseen.
      if (
        !frustum.intersectsSphere(
          ball.set(ball.center.set((c.cx + 0.5) * CHUNK, c.y + 10, (c.cz + 0.5) * CHUNK - originZ), 62),
        )
      ) {
        if (c.live) {
          c.live = false
          for (const t of c.trees) t.tier = -1
        }
        continue
      }
      c.live = true
      for (const t of c.trees) {
        if (skip && t.s >= dirs.length && (skip === 'bushes' || species[t.s].flat)) continue
        const p = species[t.s],
          { tiers, below } = p.sets[state.set],
          end = tiers.length - 1
        const pick = (i) => (state.bare && i === end && p.farBare ? p.farBare : tiers[i])
        const cy = t.y + p.centre * t.scale,
          d = Math.hypot(t.x - eye.x, cy - eye.y, t.z - eye.z)
        const size = (p.height * t.scale * zoom) / Math.max(d, 0.1)
        const edge = (p.view - d) / p.edge // below 1 the tree is dithering into the canopy surface
        const seen =
          edge > 0 &&
          frustum.intersectsSphere(ball.set(ball.center.set(t.x, cy, t.z - originZ), p.radius * t.scale))
        if (resetTiers || t.tier < 0) {
          t.tier = 0
          while (t.tier < below.length && size < below[t.tier]) t.tier++
          t.fade = 1
        } else if (t.fade >= 1) {
          let i = t.tier
          while (i < below.length && size < below[i]) i++
          while (i > 0 && size >= below[i - 1] * HYSTERESIS) i--
          if (i !== t.tier) {
            t.from = t.tier
            t.tier = i
            t.fade = state.fade && seen ? 0 : 1
            if (seen) stats.switches++
          }
        }
        if (t.fade < 1) t.fade = Math.min(1, t.fade + dt / state.fadeTime)
        if (!seen) continue
        putBlob(p, t, d)
        if (!p.small) {
          stats.drawn++
          stats.tiers[t.tier]++
        }
        if (edge < 1) {
          put(pick(end), t, edge, t.tier)
          continue
        }
        put(pick(t.tier), t, t.fade, t.tier)
        if (t.fade < 1) {
          put(pick(t.from), t, 2 + t.fade, t.from)
          stats.fading++
        }
      }
    }
  resetTiers = false
  grass.update({
    eye,
    originZ,
    frustum,
    tileAt: (x, z) => nearTiles.get(chunkKey(x, z)),
    size: NEAR_TILE,
    seg: 48,
    time: state.time,
    shown: state.grass,
  })
  stats.triangles += grass.stats.triangles
  for (const c of crownTiles.values()) c.mesh.visible = !state.bare && c.mesh.geometry.instanceCount > 0
  blobs.mesh.geometry.instanceCount = blobs.count
  for (const a of [blobs.info, blobs.shape]) {
    a.clearUpdateRanges()
    a.addUpdateRange(0, blobs.count * 4)
    a.needsUpdate = true
  }
  for (const b of batches) {
    for (const m of b.meshes) {
      m.count = b.count
      m.visible = b.count > 0 && !(state.bare && m === b.meshes[1])
    }
    if (!b.count) continue
    for (const a of [b.matrix, b.lod]) {
      a.clearUpdateRanges()
      a.addUpdateRange(0, b.count * a.itemSize)
      a.needsUpdate = true
    }
  }
}
function resize(w = innerWidth, h = innerHeight) {
  renderer.setPixelRatio(1)
  renderer.setSize(w, h)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
  picture?.resize(w, h)
}

function restart() {
  state.s = 0
  state.time = 0
  resetTiers = true
}
const keys = {
  1: () => {
    state.set = 'six'
    resetTiers = true
  },
  2: () => {
    state.set = 'ten'
    resetTiers = true
  },
  f: () => (state.fade = !state.fade),
  l: () => (state.shadows = !state.shadows),
  b: () => {
    state.bare = !state.bare
    uBare.value = +state.bare
    resetTiers = true
  },
  t: () => (uTint.value = +(state.tint = !state.tint)),
  ' ': () => (state.run = !state.run),
  r: restart,
  arrowup: () => (state.speed = Math.min(60, state.speed + 2)),
  arrowdown: () => (state.speed = Math.max(0, state.speed - 2)),
  pageup: () => (state.clear += 1),
  pagedown: () => (state.clear = Math.max(1, state.clear - 1)),
  '[': () => (state.bias = Math.max(0.25, state.bias / 1.25)),
  ']': () => (state.bias = Math.min(3, state.bias * 1.25)),
  // Changing the fade time also turns the fade on.
  ',': () => {
    state.fade = true
    state.fadeTime = Math.max(0.1, state.fadeTime - 0.1)
  },
  '.': () => {
    state.fade = true
    state.fadeTime = Math.min(3, state.fadeTime + 0.1)
  },
  v: () => (state.grass = !state.grass),
  w: () => (state.wind = state.wind ? 0 : 0.35),
  k: () => (skyUniforms.uClouds.value = 1 - skyUniforms.uClouds.value),
  m: () => (skyUniforms.uHaze.value = 1 - skyUniforms.uHaze.value),
  g: () => {
    state.walk = !state.walk
    state.pitch = state.walk ? 0 : -0.17
    state.speed = state.walk ? 3 : 16
  },
  h: () => ($('hud').hidden = !$('hud').hidden),
  c: () => {
    state.yaw = 0
    state.pitch = -0.17
  },
}
addEventListener('keydown', (e) => {
  const f = keys[e.key.toLowerCase()]
  if (f && !e.ctrlKey) {
    f()
    e.preventDefault()
  }
})
renderer.domElement.addEventListener('pointermove', (e) => {
  if (e.buttons) {
    state.yaw += e.movementX * 0.003
    state.pitch = Math.max(-1.5, Math.min(1.2, state.pitch + e.movementY * 0.003))
  }
})

let frames = 0,
  since = performance.now(),
  slowest = 0,
  switched = 0,
  last = since
function hud(now, ms) {
  frames++
  switched += stats.switches
  slowest = Math.max(slowest, ms)
  if (now - since < 500) return
  const dt = (now - since) / 1000
  $('mode').textContent =
    `${state.set === 'ten' ? '10 tiers + impostor, decimated wood' : '6 tiers + impostor, generator only'}, ${state.fade ? `cross-fade ON, ${state.fadeTime.toFixed(1)} s` : 'cross-fade OFF (press F)'}`
  $('stats').textContent =
    `${(frames / dt).toFixed(0)} fps, slowest frame ${slowest.toFixed(0)} ms\n${stats.drawn} trees, ${(stats.triangles / 1e6).toFixed(1)} M triangles\n${(switched / dt).toFixed(0)} switches/s, ${stats.fading} fading\ntrees per tier: ${stats.tiers.slice(0, -1).join(' ')}, impostors ${stats.tiers.at(-1)}\nspeed ${state.speed} m/s, shadows ${state.shadows ? 'ON' : 'OFF'}, clearance ${state.clear} m, LOD bias ${state.bias.toFixed(2)}\n${(state.s / 1000).toFixed(2)} km, over ${species[speciesAt(eye.x, eye.z, dirs.length)].name}`
  frames = switched = slowest = 0
  since = now
}
let before = ''
function tick(now) {
  const ms = now - last
  last = now
  const dt = Math.max(1e-4, Math.min(0.1, ms / 1000)) // 0 means a jump, which redraws the whole sky
  const t0 = performance.now()
  moveCamera(dt)
  const t1 = performance.now()
  updateTrees(dt)
  const t2 = performance.now()
  renderer.render(scene, camera)
  const t3 = performance.now()
  hud(now, ms)
  // ?trace lists the slow frames and where their time went.
  if (tracing) {
    if (ms > 25)
      console.log(`TRACE gap ${ms.toFixed(0)} | previous frame: ${before} | built ${built.join(' ')}`)
    before = `move ${(t1 - t0).toFixed(1)} (ground ${spent.stream.toFixed(1)}, shadow ${spent.shadow.toFixed(1)}) trees ${(t2 - t1).toFixed(1)} render ${(t3 - t2).toFixed(1)}`
    built.length = 0
    spent.stream = spent.shadow = 0
  }
  requestAnimationFrame(tick)
}

// Automated check: the pop is the change caused by the LOD update alone. Each frame is drawn at one camera
// position with the old tiers, then with the new ones. Reports 16 px blocks, since a pop is local.
async function check(post) {
  if (q.has('perf')) {
    // where a frame's time goes
    const gl = renderer.getContext(),
      px = new Uint8Array(4),
      r = {}
    const wait = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    Object.assign(state, { fade: true })
    for (const on of [false, true])
      for (const [w, h] of [[1920, 1080]])
        for (const s of [700, 2600]) {
          state.shadows = on
          resize(w, h)
          state.s = s
          resetTiers = true
          const t = { move: [], trees: [], draw: [] }
          for (let i = 0; i < 200; i++) {
            let a = performance.now()
            moveCamera(1 / 60)
            let b = performance.now()
            t.move.push(b - a)
            updateTrees(1 / 60)
            a = performance.now()
            t.trees.push(a - b)
            renderer.render(scene, camera)
            wait()
            t.draw.push(performance.now() - a)
          }
          r['shadows ' + on + ' s=' + s] = Object.fromEntries(
            Object.entries(t)
              .map(([k, v]) => {
                v = v.slice(5).sort((x, y) => x - y)
                return [k, [v[97], v[192], v.at(-1)].map((x) => +x.toFixed(1)).join(' / ')]
              })
              .concat([
                ['Mtris', +(stats.triangles / 1e6).toFixed(1)],
                ['calls', renderer.info.render.calls],
                ['tiers', stats.tiers.join(' ')],
              ]),
          )
        }
    return post('/result', JSON.stringify(r))
  }
  const part = (name) => !q.get('part') || q.get('part') === name
  resize(1280, 720)
  const gl = renderer.getContext(),
    W = 1280,
    H = 720,
    B = 16,
    a = new Uint8Array(W * H * 4),
    b = new Uint8Array(W * H * 4)
  const draw = (out) => {
    renderer.render(scene, camera)
    if (gl.getError()) throw Error('GL error')
    if (out) gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, out)
  }
  const snap = async (name) =>
    post('/save/' + name + '.png', await new Promise((r) => renderer.domElement.toBlob(r)))
  const out = {
    species: species.map((p) => p.name),
    undergrowthHeights: species.filter((p) => p.small).map((p) => +p.height.toFixed(2)),
    runs: [],
  }
  const settle = () => {
    resetTiers = true
    moveCamera(0)
    updateTrees(0)
    draw()
  }
  if (part('pops'))
    for (const [set, fade] of [
      ['six', false],
      ['ten', false],
      ['six', true],
      ['ten', true],
    ]) {
      Object.assign(state, { set, fade, s: 200, time: 0 })
      settle()
      let worst = 0,
        sum = 0,
        over = 0,
        switches = 0
      const N = 150
      for (let i = 0; i < N; i++) {
        moveCamera(1 / 60)
        // Same trees and tiers as the previous frame, new camera.
        draw(a)
        updateTrees(1 / 60)
        draw(b)
        switches += stats.switches
        let top = 0
        for (let y = 0; y < H; y += B)
          for (let x = 0; x < W; x += B) {
            let d = 0
            for (let v = y; v < y + B; v++)
              for (let u = x; u < x + B; u++) {
                const k = (v * W + u) * 4
                d += Math.abs(
                  0.2126 * (a[k] - b[k]) +
                    0.7152 * (a[k + 1] - b[k + 1]) +
                    0.0722 * (a[k + 2] - b[k + 2]),
                )
              }
            d /= B * B * 2.55
            if (d > top) top = d
            if (d > 3) over++
          }
        worst = Math.max(worst, top)
        sum += top
      }
      out.runs.push({
        set,
        fade,
        worstBlock: +worst.toFixed(1),
        meanWorstBlock: +(sum / N).toFixed(1),
        blocksOver3pc: +(over / N).toFixed(1),
        switches,
        trees: stats.drawn,
        Mtris: +(stats.triangles / 1e6).toFixed(1),
      })
    }
  Object.assign(state, { set: 'ten', fade: false })
  let clear = Infinity
  if (part('shots')) {
    // Eye level, in the first spruce, oak and beech areas along the path.
    for (const name of ['norway_spruce', 'oak', 'european_beech']) {
      const i = dirs.indexOf(name)
      let s = 0
      while (!(
        speciesAt(pathX(s), -s, dirs.length) === i &&
        speciesAt(pathX(s + 40), -s - 40, dirs.length) === i
      ))
        if ((s += 10) > 20000) throw Error('No ' + name + ' on the path')
      Object.assign(state, { walk: true, pitch: -0.12, s: s + 10 })
      settle()
      await snap('forest_walk_' + name)
    }
    // Face the nearest bracken and foxglove beside the path.
    for (const name of ['bracken', 'foxglove']) {
      let best = null
      for (let s = 200; s < 6000 && !best; s += 4) {
        state.s = s
        moveCamera(0)
        for (const t of bushesNear(eye.x, eye.z, 6)) {
          const d = Math.hypot(t.x - eye.x, t.z - eye.z)
          if (t.s === kinds[name] && d > 1.2 && d < 2.2)
            best = { s, yaw: Math.atan2(eye.x - t.x, eye.z - t.z) + Math.atan(pathSlope(s)) }
        }
      }
      if (!best) throw Error('No ' + name + ' beside the path')
      Object.assign(state, { walk: true, pitch: name === 'foxglove' ? -0.6 : -0.7, ...best })
      settle()
      await snap('forest_close_' + name)
    }
    state.yaw = 0
    // The first wide meadow, from eye level and from above.
    let open = 0
    for (let run = 0; run < 160; open += 10) {
      run = cover(pathX(open), -open) === 0 ? run + 10 : 0
      if (open > 30000) throw Error('No meadow on the path')
    }
    Object.assign(state, { walk: true, pitch: 0.04, s: open - 150 })
    settle()
    await snap('forest_meadow_walk')
    let rim = open
    while (cover(pathX(rim), -rim) < 0.8) rim += 5
    Object.assign(state, { pitch: 0, s: rim - 45 })
    settle()
    await snap('forest_rim')
    Object.assign(state, { pitch: -0.6, s: open - 60 })
    settle()
    await snap('forest_grass_close')
    Object.assign(state, { walk: false, pitch: -0.03, clear: 14, s: open - 260 })
    settle()
    await snap('forest_meadow')
    state.clear = 3
    Object.assign(state, { walk: false, pitch: -0.17 })
    for (const s of [0, 700, 1500, 2600, 9000]) {
      state.s = s
      settle()
      await snap('forest_' + s)
    }
    state.s = 700
    uTint.value = 1
    settle()
    await snap('forest_tint')
    uTint.value = 0
    state.pitch = 0.02
    state.s = 1500
    state.clear = 12
    settle()
    await snap('forest_horizon')
    state.pitch = -0.17
    state.clear = 3
    for (const set of ['six', 'ten']) {
      Object.assign(state, { set, bare: true, s: 2600 })
      uBare.value = 1
      settle()
      await snap('forest_bare_' + set)
    }
  }
  if (part('bare')) {
    Object.assign(state, { bare: true })
    uBare.value = 1
  }
  if (part('bare'))
    for (const fade of [false, true])
      for (const set of ['six', 'ten']) {
        Object.assign(state, { set, fade, s: 2600 })
        settle()
        let sum = 0,
          worst = 0
        for (let i = 0; i < 90; i++) {
          moveCamera(1 / 60)
          draw(a)
          updateTrees(1 / 60)
          draw(b)
          let top = 0
          for (let y = 0; y < H; y += B)
            for (let x = 0; x < W; x += B) {
              let d = 0
              for (let v = y; v < y + B; v++)
                for (let u = x; u < x + B; u++)
                  d += Math.abs(a[(v * W + u) * 4 + 1] - b[(v * W + u) * 4 + 1])
              top = Math.max(top, d / (B * B * 2.55))
            }
          sum += top
          worst = Math.max(worst, top)
        }
        out.runs.push({
          set: set + ' bare',
          fade,
          worstBlock: +worst.toFixed(1),
          meanWorstBlock: +(sum / 90).toFixed(1),
        })
      }
  Object.assign(state, { bare: false, fade: false })
  uBare.value = 0
  settle()
  if (part('bare')) {
    // Clearance over the tree tops along 3 km, and continuity across the origin jump.
    for (let s = 0; s < 3000; s += 3) {
      state.s = s
      moveCamera(0)
      for (const t of treesNear(eye.x, eye.z, 8)) {
        const h = Math.hypot(t.x - eye.x, t.z - eye.z)
        if (h < 2) clear = Math.min(clear, eye.y - t.top)
      }
    }
    out.lowestClearanceOverTops = +clear.toFixed(2)
    state.wind = 0
    const j = REBASE / 2
    state.s = j - 1e-6
    settle()
    draw(a)
    state.s = j + 1e-6
    settle()
    draw(b)
    let jump = 0
    for (let i = 0; i < a.length; i++) jump += Math.abs(a[i] - b[i])
    out.originJumpMeanChange = +(jump / a.length).toFixed(4)
  }
  if (part('timing')) {
    // Real speed: draw flat out and wait for the GPU.
    Object.assign(state, { set: 'ten', fade: true, s: 700, wind: 0.35 })
    resize(1920, 1080)
    settle()
    const px = new Uint8Array(4),
      times = []
    for (let i = 0; i < 180; i++) {
      const t0 = performance.now()
      moveCamera(1 / 60)
      updateTrees(1 / 60)
      draw()
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
      times.push(performance.now() - t0)
    }
    times.sort((x, y) => x - y)
    out.ms1080p = {
      median: +times[90].toFixed(1),
      p99: +times[178].toFixed(1),
      worst: +times[179].toFixed(1),
    }
  }
  await post('/result', JSON.stringify(out))
}

// Ready when globalThis.film exists. film.still(seconds) draws one picture, film.run(from, to) plays it.
async function startFilm() {
  document.body.style.cursor = 'none'
  $('hud').hidden = true
  // The path is planned before its undergrowth has been streamed in.
  const planned = new Map()
  const plantsNear = (x, z, r) => {
    const found = []
    for (let cz = Math.floor((z - r) / CHUNK); cz <= Math.floor((z + r) / CHUNK); cz++)
      for (let cx = Math.floor((x - r) / CHUNK); cx <= Math.floor((x + r) / CHUNK); cx++) {
        const k = chunkKey(cx, cz)
        if (!planned.has(k)) planned.set(k, chunkUndergrowth(cx, cz, species, kinds))
        found.push(...planned.get(k))
      }
    return found
  }
  film = planPath(q, treesNear, plantsNear, (t) => (species[t.s].flat ? 0.75 : 3 * t.scale))
  Object.assign(state, { walk: !film.fly, bias: +(q.get('bias') ?? 1), fadeTime: 0.8 })
  camera.fov = +(q.get('fov') ?? 50)
  picture = createFinish(renderer, camera, lightUniforms, {
    beams: +(q.get('beams') ?? 0.6),
    scale: +(q.get('scale') ?? 1),
    warm: [1, 0.86, 0.62],
  })
  resize()
  const still = (t) => {
    state.time = t
    resetTiers = true
    moveCamera(0)
    updateTrees(0)
    picture.render(scene)
  }
  // Draw every tier once, so none is uploaded during the shot.
  still(0)
  for (const b of batches)
    for (const m of b.meshes) {
      b.matrix.array.set([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1e4, 0, 1])
      b.matrix.needsUpdate = true
      m.count = 1
      m.visible = true
    }
  picture.render(scene)
  still(0)
  // The number of the step in 16 black or white blocks along the bottom edge, for checking a recording for missed frames.
  const mark = (step) => {
    renderer.setScissorTest(true)
    for (let bit = 0; bit < 16; bit++) {
      renderer.setScissor(bit * 24, 0, 24, 12)
      renderer.setClearColor((step >> bit) & 1 ? 0xffffff : 0, 1)
      renderer.clear()
    }
    renderer.setScissorTest(false)
    renderer.setClearColor(0, 0)
  }
  globalThis.film = {
    seconds: film.seconds,
    closest: film.closest,
    still,
    // Plays in real time. The browser's timestamps can follow another screen, so the steps are evened out to 1/60 s
    // and pulled gently towards the real clock. After a missed frame the picture jumps to where it should be.
    run: (from = 0, to = film.seconds, numbered = false) =>
      new Promise((done) => {
        const log = { gaps: [], jumps: 0, drift: 0 }
        let before = 0,
          begun = 0
        const frame = (now) => {
          requestAnimationFrame(state.time < to ? frame : () => done(log))
          begun ||= now
          const late = from + (now - begun) / 1000 - state.time - 1 / 60 // seconds behind the real clock after this step
          const jump = Math.abs(late) > 0.022
          if (jump) log.jumps++
          log.drift = Math.max(log.drift, Math.abs(late))
          const dt = Math.max(1e-6, 1 / 60 + (jump ? late : late * 0.03))
          if (before) log.gaps.push(now - before)
          before = now
          moveCamera(dt)
          updateTrees(dt)
          picture.render(scene)
          if (numbered) mark(log.gaps.length + 1)
        }
        still(from)
        requestAnimationFrame(frame)
      }),
  }
}

async function start() {
  resize()
  addEventListener('resize', () => resize())
  await loadTextureInfo()
  const mean = textureInfo.ground.grass.mean
  MEADOW = mean.map((v, i) => v * [0.67, 0.5, 0.71][i])
  uGrassMean.value.fromArray(mean)
  for (const [i, d] of dirs.entries()) {
    $('mode').textContent = `Growing trees ${i + 1} of ${dirs.length}`
    await new Promise((r) => setTimeout(r, 20))
    await loadSpecies(d)
  }
  for (const name of Object.keys(UNDERGROWTH)) {
    $('mode').textContent = 'Growing ' + name
    await new Promise((r) => setTimeout(r, 20))
    loadUndergrowth(name)
  }
  await loadGround()
  heightAt = canopyPath(treesNear)
  if (q.has('film')) return startFilm()
  // Upload every tier now. Otherwise the first use of each one stalls the flight.
  // ?s=metres starts further along the path, ?walk starts on the ground.
  if (q.has('s')) state.s = +q.get('s')
  if (q.has('walk')) keys.g()
  moveCamera(0)
  for (const b of batches) {
    b.count = 1
    b.matrix.array.set([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1e4, 0, 1])
    b.matrix.needsUpdate = true
    for (const m of b.meshes) {
      m.count = 1
      m.visible = true
    }
  }
  for (const l of grass.levels) {
    l.mesh.visible = true
    l.mesh.geometry.instanceCount = 1
  }
  renderer.render(scene, camera)
  if (checking) return check((u, body) => fetch(u, { method: 'POST', body }))
  last = since = performance.now()
  requestAnimationFrame(tick)
}
const failed = (e) => {
  console.error(e)
  $('mode').textContent = 'Error: ' + (e.message ?? e)
  if (checking)
    fetch('/result', { method: 'POST', body: JSON.stringify({ error: e.stack ?? String(e) }) })
}
addEventListener('error', (e) => failed(e.error ?? e.message))
if (checking) {
  const log = console.error
  console.error = (...x) => {
    log(...x)
    fetch('/result', { method: 'POST', body: JSON.stringify({ error: x.join(' ').slice(0, 3000) }) })
  }
}
start().catch(failed)
