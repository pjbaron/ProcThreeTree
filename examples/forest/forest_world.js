// Endless deterministic world: terrain height, species regions, tree placement and flight path.
// Everything is a pure function of world position, so the same distance always gives the same view.
export const CHUNK = 48
const CELL = 8,
  PER = CHUNK / CELL

export function hash(x, y, k = 0) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(k + 1, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
// Perlin gradient noise, about -1 to 1.
export function perlin(x, y, k) {
  const xi = Math.floor(x),
    yi = Math.floor(y),
    fx = x - xi,
    fy = y - yi
  const g = (i, j) => {
    const a = hash(xi + i, yi + j, k) * Math.PI * 2
    return Math.cos(a) * (fx - i) + Math.sin(a) * (fy - j)
  }
  const s = (t) => t * t * t * (t * (t * 6 - 15) + 10),
    u = s(fx),
    v = s(fy)
  const a = g(0, 0) + u * (g(1, 0) - g(0, 0)),
    b = g(0, 1) + u * (g(1, 1) - g(0, 1))
  return 1.41 * (a + v * (b - a))
}
export const ground = (x, z) =>
  120 * perlin(x / 1700, z / 1700, 53) +
  34 * perlin(x / 420, z / 420, 50) +
  11 * perlin(x / 150, z / 150, 51) +
  1.6 * perlin(x / 38, z / 38, 52)

// Region = the species with the highest noise field. The jitter mixes trees along the borders.
export function speciesAt(x, z, count, jitter = null) {
  let best = 0,
    top = -Infinity
  for (let i = 0; i < count; i++) {
    const n = perlin(x / 230 + i * 17.3, z / 230 - i * 9.1, 10 + i) + (jitter ? 0.16 * jitter(i) : 0)
    if (n > top) {
      top = n
      best = i
    }
  }
  return best
}

// 0 in the forest, 1 in open meadow, with an edge about 15 m wide.
const margin = (x, z) =>
  (perlin(x / 560, z / 560, 33) + 0.28 * perlin(x / 130, z / 130, 34) - 0.1) / 0.06 // about 1 per 15 m, 0 at the last trees
export const meadow = (x, z) => Math.max(0, Math.min(1, margin(x, z)))
const density = (x, z) =>
  (1.05 + 1.5 * Math.min(0, perlin(x / 95, z / 95, 30) + 0.32)) * (1 - meadow(x, z))
// 0 in a clearing, 1 under closed canopy.
export const cover = (x, z) => Math.max(0, Math.min(1, density(x, z)))

// Bushes along the forest edge and in clearings, bracken in drifts under the trees, foxgloves in the half shade.
// kinds = indices into species: { hazel, dogwood, bracken, brackenB, brackenC, foxglove, foxgloveB }
const SMALL = 4
export function chunkUndergrowth(cx, cz, species, kinds) {
  const plants = [],
    n = CHUNK / SMALL
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const gx = cx * n + i,
        gz = cz * n + j,
        x = (gx + hash(gx, gz, 21)) * SMALL,
        z = (gz + hash(gx, gz, 22)) * SMALL
      const m = margin(x, z)
      if (m > 0.9) continue
      const edge = Math.max(0, 1 - Math.abs(m + 0.25) / 1.1),
        gap = m < 0 ? 1 - cover(x, z) : 0,
        drift = perlin(x / 26, z / 26, 80)
      const bush = 0.5 * edge + 0.35 * gap + 0.012,
        fern = m < 0.3 ? Math.max(0, Math.min(0.8, 0.12 + 1.9 * drift)) : 0,
        bell = 0.1 * (edge + gap),
        pick = hash(gx, gz, 23)
      let s,
        scale = hash(gx, gz, 24)
      if (pick < bush) {
        s = perlin(x / 40, z / 40, 81) + 0.5 * hash(gx, gz, 25) > 0.25 ? kinds.dogwood : kinds.hazel
        scale = 0.4 + 0.6 * scale
      } else if (pick < bush + fern) {
        s = [kinds.bracken, kinds.brackenB, kinds.brackenC][Math.floor(hash(gx, gz, 28) * 3)]
        scale = 0.6 + 0.6 * scale
      } else if (pick < bush + fern + bell) {
        s = hash(gx, gz, 28) < 0.5 ? kinds.foxglove : kinds.foxgloveB
        scale = 0.6 + 0.4 * scale
      } else continue
      const y = ground(x, z) - 0.05
      plants.push({
        s,
        x,
        y,
        z,
        scale,
        yaw: hash(gx, gz, 26) * Math.PI * 2,
        shade: 0.86 + 0.28 * hash(gx, gz, 27),
        top: y + species[s].top * scale,
        tier: -1,
        from: -1,
        fade: 1,
      })
    }
  return plants
}

// count = how many of the species are trees.
export function chunkTrees(cx, cz, species, count) {
  const trees = []
  for (let j = 0; j < PER; j++)
    for (let i = 0; i < PER; i++) {
      const gx = cx * PER + i,
        gz = cz * PER + j
      const x = (gx + 0.12 + 0.76 * hash(gx, gz, 1)) * CELL,
        z = (gz + 0.12 + 0.76 * hash(gx, gz, 2)) * CELL
      // Mostly closed canopy, with occasional clearings.
      if (hash(gx, gz, 3) > density(x, z)) continue
      const s = speciesAt(x, z, count, (k) => hash(gx, gz, 60 + k) * 2 - 1)
      const scale = 0.78 + 0.5 * hash(gx, gz, 4),
        y = ground(x, z) - 0.15
      trees.push({
        s,
        x,
        y,
        z,
        scale,
        yaw: hash(gx, gz, 5) * Math.PI * 2,
        shade: 0.86 + 0.28 * hash(gx, gz, 6),
        top: y + species[s].top * scale,
        tier: -1,
        from: -1,
        fade: 1,
      })
    }
  return trees
}

// The path meanders along -z. s is the distance travelled along z.
export const pathX = (s) => 70 * Math.sin(s / 310) + 26 * Math.sin(s / 127)
export const pathSlope = (s) => (70 / 310) * Math.cos(s / 310) + (26 / 127) * Math.cos(s / 127)

// Height of the canopy under the path: an envelope over nearby tree tops, then a
// Gaussian blur. It depends on s only, so repeated flights are identical.
const STEP = 4
export function canopyPath(treesNear) {
  const cache = new Map()
  function envelope(k) {
    let y = cache.get(k)
    if (y !== undefined) return y
    const s = k * STEP,
      x = pathX(s),
      z = -s
    y = ground(x, z) + 4
    for (const t of treesNear(x, z, 36))
      y = Math.max(y, t.top - 0.42 * Math.max(0, Math.hypot(t.x - x, t.z - z) - 5))
    cache.set(k, y)
    if (cache.size > 400) cache.delete(cache.keys().next().value)
    return y
  }
  return (s) => {
    let sum = 0,
      weight = 0
    const c = s / STEP
    for (let k = Math.floor(c) - 7; k <= Math.floor(c) + 8; k++) {
      const w = Math.exp(-((k - c) ** 2) / 12.5) - Math.exp(-(7 ** 2) / 12.5)
      if (w > 0) {
        sum += w * envelope(k)
        weight += w
      }
    }
    return sum / weight
  }
}
