// node export_wood.mjs <species> <seed> <outDir> [tiers=10] [lastPercent=3]
import { mkdirSync, writeFileSync } from 'node:fs'
import { createMeshLOD, createTree } from '../../src/index.js'
import { factorFor, tierPercents } from './tiers.mjs'
const [species, seed, out, count = 10, last = 3] = process.argv.slice(2)
if (!out) throw Error('Usage: node export_wood.mjs <species> <seed> <outDir> [tiers] [lastPercent]')
const recipe = { species, seed: +seed }
const tree = createTree({ ...recipe, resolution: 128 })
const g = tree.children[0].geometry
mkdirSync(out, { recursive: true })
const attributes = Object.entries(g.attributes).map(([name, a]) => {
  if (!(a.array instanceof Float32Array)) throw Error(`Wood attribute ${name} is not Float32`)
  writeFileSync(`${out}/wood_${name}.f32`, a.array)
  return { name, size: a.itemSize }
})
writeFileSync(`${out}/wood_index.u32`, Uint32Array.from(g.index.array))
const tiers = tierPercents(+count, +last)
  .slice(1)
  .map((percent, i) => {
    const factor = factorFor(tree, percent)
    const lod = createMeshLOD(tree, factor)
    const [wood, leaf] = lod.children.map((m) => m.geometry.index.count / 3)
    lod.dispose()
    return { tier: i + 1, percent, factor, wood, leaf }
  })
writeFileSync(
  `${out}/source.json`,
  JSON.stringify(
    { recipe, attributes, triangles: tree.stats.triangles, woodTriangles: g.index.count / 3, tiers },
    null,
    1,
  ),
)
console.log(species, 'wood', g.index.count / 3, 'total', tree.stats.triangles)
console.table(tiers)
