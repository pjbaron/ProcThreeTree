// Shared by the exporter and the viewer: the tier plan and the foliage tiers.
import { createMeshLOD, planTreeLODs } from '../../src/index.js'

// Percent of LOD 0 triangles for each tier, geometric from 100 to last.
export const tierPercents = (count, last) =>
  Array.from({ length: count }, (_, i) => 100 * (last / 100) ** (i / (count - 1)))

// Switch heights (percent of viewport), geometric over the generator's own range.
export function tierThresholds(tree, count) {
  const { thresholds } = planTreeLODs(tree, { count: 6, system: 'none' })
  const near = thresholds[0],
    far = thresholds.at(-1)
  return Array.from({ length: count - 1 }, (_, i) => near * (far / near) ** (i / (count - 2)))
}

// planTreeLODs allows at most 6 levels, so solve one level at a time.
export const factorFor = (tree, percent) =>
  planTreeLODs(tree, { count: 2, system: 'none', details: [100, percent] }).levels[1].factor

// The generator moves conifer shoots onto its own simplified wood. Decimated
// wood stays on the original surface, so the shoots must not move.
export function foliageTier(tree, factor) {
  const crown = tree.children[1].geometry
  const links = crown.rigLinks
  crown.rigLinks = undefined
  try {
    return createMeshLOD(tree, factor)
  } finally {
    crown.rigLinks = links
  }
}
