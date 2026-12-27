// Small plants as full geometry. The generator has these only as flat crossed sheets.
// Every tier comes from the same random numbers, so all tiers of a plant have the same fronds in the same places.
import * as T from 'three'
import { hash } from './forest_world.js'

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z),
  UP = V(0, 1, 0)
class Shape {
  constructor() {
    this.p = []
    this.n = []
    this.c = []
    this.uv = []
  }
  // A leaf as a strip folded along its midrib. picture = which of the four painted leaves, or -1 for none.
  leaf(cuts, row, picture) {
    const u0 = (picture & 1) / 2,
      v0 = ((picture >> 1) & 1) / 2,
      uv = (x, v) => (picture < 0 ? undefined : [u0 + 0.5 * x, v0 + 0.004 + 0.492 * v])
    for (let i = 0; i < cuts; i++) {
      const f = i / cuts,
        g = (i + 1) / cuts,
        a = row(f),
        b = row(g)
      for (const [x, y, h, u] of [
        [a.l, b.l, 0.3, 0.99],
        [a.q, b.q, -0.3, 0.01],
      ]) {
        const n = a.n.clone().addScaledVector(a.side, -h).normalize()
        this.tri(a.p, x, b.p, n, a.c, a.e, b.c, [uv(0.5, f), uv(u, f), uv(0.5, g)])
        this.tri(b.p, x, y, n, b.c, a.e, b.e, [uv(0.5, g), uv(u, f), uv(u, g)])
      }
    }
  }
  tri(a, b, c, n, ca, cb = ca, cc = ca, uv = []) {
    for (let i = 0; i < 3; i++) this.uv.push(...(uv[i] ?? [-1, -1])) // below 0: plain colour
    for (const [v, k] of [
      [a, ca],
      [b, cb],
      [c, cc],
    ]) {
      this.p.push(v.x, v.y, v.z)
      this.n.push(n.x, n.y, n.z)
      this.c.push(k.r, k.g, k.b)
    }
  }
  // A tube with `sides` sides along points; two sides make a flat ribbon.
  tube(points, radii, sides, colours) {
    const rings = points.map((p, i) => {
      const along = points[Math.min(i + 1, points.length - 1)]
        .clone()
        .sub(points[Math.max(i - 1, 0)])
        .normalize()
      const x = V(1, 0, 0.01).cross(along).normalize(),
        y = along.clone().cross(x)
      return Array.from({ length: sides }, (_, k) => {
        const a = (k / sides) * Math.PI * 2,
          n = x.clone().multiplyScalar(Math.cos(a)).addScaledVector(y, Math.sin(a))
        return { p: p.clone().addScaledVector(n, radii[i]), n }
      })
    })
    for (let i = 1; i < rings.length; i++)
      for (let k = 0; k < (sides === 2 ? 1 : sides); k++) {
        const a = rings[i - 1][k],
          b = rings[i - 1][(k + 1) % sides],
          c = rings[i][k],
          d = rings[i][(k + 1) % sides]
        this.tri(a.p, b.p, c.p, a.n, colours[i - 1], colours[i - 1], colours[i])
        this.tri(c.p, b.p, d.p, a.n, colours[i], colours[i - 1], colours[i])
      }
  }
  geometry() {
    const g = new T.BufferGeometry()
    for (const [k, a] of [
      ['position', this.p],
      ['normal', this.n],
      ['color', this.c],
    ])
      g.setAttribute(k, new T.Float32BufferAttribute(a, 3))
    g.setAttribute('uv', new T.Float32BufferAttribute(this.uv, 2))
    g.setIndex([...Array(this.p.length / 3).keys()])
    return g
  }
}
const mix = (a, b, t) => a.clone().lerp(b, Math.max(0, Math.min(1, t)))

// tiers 0 and 1: every side branch is a curved strip with a painted fern leaf. 2: each side branch is a kite. 3: half the side branches, one triangle each.
function bracken(tier, seed) {
  const s = new Shape(),
    r = (i, k) => hash(i, k, 400 + seed),
    dark = new T.Color('#3f6424'),
    leaf = new T.Color('#5d8430'),
    tip = new T.Color('#a3bd4c'),
    stalk = new T.Color('#6f7a35'),
    foot = new T.Color('#4a3a22')
  const fronds = 7 + Math.floor(r(0, 9) * 3)
  for (let f = 0; f < fronds; f++) {
    const turn = ((f + 0.7 * r(f, 0)) / fronds) * Math.PI * 2,
      out = V(Math.cos(turn), 0, Math.sin(turn)),
      inner = f % 3 === 0
    const long = (inner ? 1.25 : 1.05) * (0.8 + 0.35 * r(f, 1)),
      from = inner ? 0.1 : 0.3 + 0.15 * r(f, 2),
      bend = (inner ? 0.95 : 1.25) + 0.35 * r(f, 3),
      curl = (r(f, 4) - 0.5) * 0.7
    // The midrib rises, then arches over.
    const N = 24,
      mid = [V(out.x * 0.03, 0, out.z * 0.03)],
      along = []
    for (let i = 0; i <= N; i++) {
      const t = i / N,
        a = from + bend * t ** 1.4,
        b = turn + curl * t * t,
        d = V(Math.cos(b) * Math.sin(a), Math.cos(a), Math.sin(b) * Math.sin(a))
      along.push(d)
      if (i < N) mid.push(mid[i].clone().addScaledVector(d, long / N))
    }
    const at = (t) => {
        const x = Math.min(N - 1e-6, t * N),
          i = Math.floor(x)
        return mid[i].clone().lerp(mid[i + 1], x - i)
      },
      dir = (t) => along[Math.round(t * N)]
    const cuts = tier < 2 ? 12 : tier === 2 ? 6 : 3,
      ts = Array.from({ length: cuts + 1 }, (_, i) => i / cuts)
    s.tube(
      ts.map(at),
      ts.map((t) => 0.0055 * (1 - 0.85 * t) * (tier === 3 ? 1.6 : 1)),
      tier < 2 ? 4 : 2,
      ts.map((t) => mix(foot, stalk, t * 5)),
    )
    const PAIRS = 15,
      bare = 0.3,
      fresh = 0.75 + 0.4 * r(f, 5),
      light = (c) => c.clone().multiplyScalar(fresh)
    for (let i = 0; i < PAIRS; i += tier === 3 ? 2 : 1) {
      const u = (i + 0.5) / PAIRS,
        t = bare + (1 - bare) * (1 - (1 - u) ** 1.25),
        base = at(t),
        T0 = dir(t),
        S = T0.clone().cross(UP).normalize(),
        Up = S.clone().cross(T0).normalize()
      const size = 0.4 * long * (1 - u) ** 0.9 * (0.72 + 0.28 * Math.min(1, u * 6)) + 0.02
      for (const side of [-1, 1]) {
        const k = f * 97 + i * 2 + (side + 1) / 2,
          sweep = 0.28 + 0.35 * u + 0.15 * (r(k, 20) - 0.5),
          lift = 0.16 + 0.2 * (r(k, 21) - 0.5)
        const D = S.clone()
            .multiplyScalar(side)
            .addScaledVector(T0, sweep)
            .addScaledVector(Up, lift)
            .normalize(),
          sag = 0.12 + 0.22 * r(k, 22)
        const point = (v) =>
          base
            .clone()
            .addScaledVector(D, size * v)
            .add(V(0, -sag * size * v * v, 0))
        const Across = T0.clone().addScaledVector(D, -T0.dot(D)).normalize(),
          n = Up.clone().multiplyScalar(0.6).addScaledVector(UP, 0.7).normalize()
        const half = Math.min(0.3 * size, (0.62 * (1 - bare) * long * 1.25 * (1 - u) ** 0.25) / PAIRS), // as wide as the space between branches
          old = light(mix(dark, leaf, 0.25 + 0.75 * t)),
          young = light(mix(leaf, tip, 0.25 + 0.75 * u))
        if (tier >= 2) {
          const w = half * (tier === 3 ? 1.5 : 0.95),
            a = point(0),
            b = point(1),
            m = point(0.38)
          if (tier === 3)
            s.tri(
              a.clone().addScaledVector(Across, -w * 0.8),
              a.clone().addScaledVector(Across, w * 0.8),
              b,
              n,
              old,
              old,
              young,
            )
          else {
            const l = m.clone().addScaledVector(Across, w),
              q = m.clone().addScaledVector(Across, -w),
              c = mix(old, young, 0.4)
            s.tri(a, l, b, n, old, c, young)
            s.tri(a, b, q, n, old, young, c)
          }
          continue
        }
        s.leaf(
          [5, 2][tier],
          (v) => {
            const w = half * 1.1,
              c = point(v * 1.04),
              up = n.clone().multiplyScalar(w * 0.22)
            return {
              p: c,
              l: c.clone().addScaledVector(Across, w).add(up),
              q: c.clone().addScaledVector(Across, -w).add(up),
              n,
              side: Across,
              c: mix(old, young, v),
              e: mix(old, young, v + 0.2),
            }
          },
          k,
        )
      }
    }
  }
  return s.geometry()
}

function foxglove(tier, seed) {
  const s = new Shape(),
    r = (i, k) => hash(i, k, 500 + seed),
    dark = new T.Color('#3e6330'),
    leaf = new T.Color('#6b8d4e'),
    stem = new T.Color('#7b9156'),
    pink = new T.Color('#b8408f'),
    pale = new T.Color('#e3a5cf'),
    bud = new T.Color('#a9b878')
  const blade = (base, turn, long, wide, rise, fall, cuts) => {
    const out = V(Math.cos(turn), 0, Math.sin(turn)),
      side = V(-out.z, 0, out.x)
    // Nearly the full width all along: the painted leaf gives the outline. Without paint the strip has to taper itself.
    const row = (v) => {
      const p = base
          .clone()
          .addScaledVector(out, long * v * 0.95)
          .add(V(0, long * (rise * v - fall * v * v), 0)),
        w =
          wide * (tier < 2 ? 1.15 : v > 0.999 ? 0 : Math.sin(Math.PI * (0.08 + 0.92 * v) ** 0.8) ** 0.8)
      return {
        p,
        l: p
          .clone()
          .addScaledVector(side, w)
          .add(V(0, w * 0.35, 0)),
        q: p
          .clone()
          .addScaledVector(side, -w)
          .add(V(0, w * 0.35, 0)),
        side,
        c: mix(dark, leaf, 0.2 + v),
        e: mix(leaf, bud, v * 0.4),
        n: UP.clone()
          .addScaledVector(out, 0.5 * (2 * fall * v - rise))
          .normalize(),
      }
    }
    s.leaf(cuts, row, tier < 2 ? Math.round(turn * 10) : -1)
  }
  const leaves = tier === 3 ? 6 : 11,
    cuts = [7, 4, 2, 2][tier]
  for (let i = 0; i < leaves; i++)
    blade(
      V(0, 0.03, 0),
      i * 2.4 + r(i, 1),
      0.24 + 0.16 * r(i, 2),
      0.055 + 0.025 * r(i, 3),
      0.5 + 0.4 * r(i, 4),
      0.75,
      cuts,
    )
  const spikes = 1 + Math.floor(r(0, 5) * 2.2)
  for (let f = 0; f < spikes; f++) {
    const high = (1.35 - 0.3 * f) * (0.85 + 0.2 * r(f, 6)),
      a = r(f, 7) * 6.28,
      lean = 0.1 + 0.16 * f,
      sun = 2.4 + 0.5 * (r(f, 8) - 0.5)
    const at = (t) => V(Math.cos(a) * lean * t * t + 0.05 * f, high * t, Math.sin(a) * lean * t * t),
      n = tier < 2 ? 8 : 3,
      ts = Array.from({ length: n + 1 }, (_, i) => i / n)
    s.tube(
      ts.map(at),
      ts.map((t) => 0.0085 * (1 - 0.75 * t)),
      [6, 4, 3, 2][tier],
      ts.map(() => stem),
    )
    if (tier < 3)
      for (let i = 0; i < 6; i++)
        blade(at(0.08 + i * 0.05), i * 2.4 + f, 0.17 - 0.018 * i, 0.035, 0.6, 0.7, Math.min(cuts, 4))
    const bells = 34
    for (let i = 0; i < bells; i += tier === 3 ? 2 : 1) {
      const u = i / bells,
        p = at(0.4 + 0.6 * u ** 0.9),
        turn = sun + ((i * 1.7) % 2.6) - 1.3 + 0.3 * r(i, 9),
        out = V(Math.cos(turn), 0, Math.sin(turn)),
        open = Math.max(0, 1 - (u / 0.8) ** 3)
      const size = 0.012 + 0.036 * open,
        d = out
          .clone()
          .add(V(0, 0.35 - 1.05 * open, 0))
          .normalize(),
        x = d.clone().cross(UP).normalize(),
        y = x.clone().cross(d),
        colour = mix(bud, pink, open * 3),
        lip = mix(bud, pale, open * 1.6)
      if (tier >= 2) {
        const w = size * (tier === 3 ? 0.75 : 0.5),
          e = p.clone().addScaledVector(d, size * 1.15)
        s.tri(
          p,
          e.clone().addScaledVector(x, w),
          e.clone().addScaledVector(x, -w),
          out,
          colour,
          colour,
          colour,
        )
        s.tri(
          p,
          e.clone().addScaledVector(y, w),
          e.clone().addScaledVector(y, -w),
          out,
          colour,
          lip,
          colour,
        )
        continue
      }
      const sides = tier === 0 ? 8 : 5,
        profile =
          tier === 0
            ? [
                [0, 0.1],
                [0.25, 0.3],
                [0.75, 0.34],
                [1, 0.42 + 0.06 * open],
              ]
            : [
                [0, 0.12],
                [0.35, 0.33],
                [1, 0.42],
              ]
      const start = p.clone().addScaledVector(out, 0.008)
      const ring = ([v, w], i2) =>
        Array.from({ length: sides }, (_, k) => {
          const b = (k / sides) * Math.PI * 2,
            m = x.clone().multiplyScalar(Math.cos(b)).addScaledVector(y, Math.sin(b)),
            reach = v + (i2 === profile.length - 1 && Math.sin(b) < -0.5 ? 0.16 : 0)
          return {
            p: start
              .clone()
              .addScaledVector(d, size * 1.15 * reach)
              .addScaledVector(m, size * w),
            n: m,
          }
        })
      const rings = profile.map(ring)
      for (let j = 1; j < rings.length; j++)
        for (let k = 0; k < sides; k++) {
          const A = rings[j - 1][k],
            B = rings[j - 1][(k + 1) % sides],
            C = rings[j][k],
            D = rings[j][(k + 1) % sides],
            c0 = colour,
            c1 = j === rings.length - 1 ? lip : colour
          const m = A.n.clone().add(B.n).normalize()
          s.tri(A.p, B.p, C.p, m, c0, c0, c1)
          s.tri(C.p, B.p, D.p, m, c1, c0, c1)
        }
    }
  }
  return s.geometry()
}
export const PLANTS = { bracken, foxglove }

// The painted leaf for each plant comes from the tree generator: a tree is grown only for its leaf texture.
const PAINT = {
  bracken: { shape: 'fern', leaf: '#5d8430', tips: '#8aa84a' },
  foxglove: { shape: 'oval', leaf: '#6b8d4e', tips: '#93a866' },
}
export function paintLeaf(createTree, name) {
  const map = createTree({
      species: 'English Oak',
      seed: 3,
      resolution: 1024,
      barkResolution: 256,
      ...PAINT[name],
    }).maps.leaf.albedo,
    d = map.image.data,
    sum = [0, 0, 0],
    c = new T.Color()
  let n = 0
  for (let i = 0; i < d.length; i += 28)
    if (d[i + 3] > 128) {
      n++
      c.setRGB(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, T.SRGBColorSpace)
      sum[0] += c.r
      sum[1] += c.g
      sum[2] += c.b
    }
  if (!n) throw Error('Empty leaf texture for ' + name)
  return { map, mean: new T.Color(sum[0] / n, sum[1] / n, sum[2] / n) }
}
export function plantMaterial({ map, mean }) {
  const uSway = { value: new T.Vector2() },
    m = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: T.DoubleSide })
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uSway, uPaint: { value: map }, uMean: { value: mean } })
    if (!shader.fragmentShader.includes('#include <map_fragment>'))
      throw Error('Unexpected shader layout')
    for (const [k, part] of [
      ['vertexShader', '#include <begin_vertex>'],
      ['fragmentShader', '#include <normal_fragment_begin>'],
    ])
      if (!shader[k].includes(part)) throw Error('Unexpected shader layout')
    shader.vertexShader =
      'uniform vec2 uSway;\nvarying vec2 vPaint;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
  vPaint = uv;
  float phase = instanceMatrix[3].x * .4 + instanceMatrix[3].z * .3 + position.x * 2.;
  transformed.xz += uSway.y * position.y * position.y * vec2(.06 + .05 * sin(uSway.x * 1.9 + phase), .05 * sin(uSway.x * 2.6 + phase * 1.3));`,
      )
    // Thin leaves take light from both sides, less from below.
    // The paint is divided by its mean, so painted and plain tiers have the same average colour.
    shader.fragmentShader =
      'uniform sampler2D uPaint;\nuniform vec3 uMean;\nvarying vec2 vPaint;\n' +
      shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
  vec4 paint = texture2D(uPaint, vPaint);
  if (vPaint.x >= 0.) { if (paint.a < .43) discard; diffuseColor.rgb *= paint.rgb / uMean; }`,
        )
        .replace(
          '#include <normal_fragment_begin>',
          'float faceDirection = 1.;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;\nif (!gl_FrontFacing) diffuseColor.rgb *= .82;',
        )
  }
  m.customProgramCacheKey = () => 'small-plant'
  return { material: m, updateWind: (time, wind) => uSway.value.set(time, wind) }
}
