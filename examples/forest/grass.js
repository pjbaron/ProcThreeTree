// Grass blades and flowers around the camera. Each 4 m patch lies in one cell of the ground mesh and carries that cell's corner values.
// Blades have a rank. With distance the higher ranks narrow to nothing and the rest widen, so the change is gradual and has no tiers to pop.
// Height never depends on distance: a plant that grows taller as the eye approaches is easy to see, above all a flower.
import * as T from 'three'
import { hash } from './forest_world.js'

export const PATCH = 4,
  GRASS = 150 // metres
const PER_PATCH = 7600,
  FULL = 9,
  FALL = 1.6,
  CAP = 3000
const LEVELS = [0, 9, 13, 19, 27, 38, 54, 76, 108] // each level draws only the blades that can show from this distance on
const keep = (d) => Math.min(1, (FULL / Math.max(d, 0.1)) ** FALL)

export function createGrass(scene, { mean, lightUniforms, lightPars, haze, wind }) {
  const pos = [],
    blade = [],
    index = [[], [], []],
    ends = []
  for (let i = 0, v = 0; i < PER_PATCH; i++) {
    const rank = (i + 0.5) / PER_PATCH,
      flower = hash(i, 5, 300) < 0.02
    const b = [hash(i, 1, 300), hash(i, 2, 300), rank, hash(i, 3, 300)]
    if (flower) {
      pos.push(0, -1, 1, 1, 0, 1, 0, 1, 1, -1, 0, 1)
      for (let k = 0; k < 4; k++) blade.push(...b)
      for (const x of index) x.push(v, v + 1, v + 2, v, v + 2, v + 3)
      v += 4
    } else {
      pos.push(-1, 0, 0, 1, 0, 0, -1, 0.35, 0, 1, 0.35, 0, -1, 0.72, 0, 1, 0.72, 0, 0, 1, 0)
      for (let k = 0; k < 7; k++) blade.push(...b)
      index[0].push(
        v,
        v + 1,
        v + 2,
        v + 2,
        v + 1,
        v + 3,
        v + 2,
        v + 3,
        v + 4,
        v + 4,
        v + 3,
        v + 5,
        v + 4,
        v + 5,
        v + 6,
      )
      index[1].push(v, v + 1, v + 4, v + 4, v + 1, v + 5, v + 4, v + 5, v + 6)
      index[2].push(v, v + 1, v + 6)
      v += 7
    }
    ends.push(index.map((x) => x.length))
  }
  const position = new T.Float32BufferAttribute(pos, 3),
    blades = new T.Float32BufferAttribute(blade, 4),
    indices = index.map((x) => new T.BufferAttribute(new Uint32Array(x), 1))
  const material = new T.MeshStandardMaterial({ roughness: 1, side: T.DoubleSide }),
    uTime = { value: 0 }
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, lightUniforms, { uTime, uWind: wind, uGrassMean: mean })
    shader.vertexShader = shader.vertexShader
      .replace(
        'void main() {',
        `
attribute vec4 aBlade, aPlace, aHeight, aOpen, aLush, aBright, aSlopeX, aSlopeZ;
attribute vec2 aTile;
uniform float uTime, uWind;
uniform vec3 uGrassMean;
varying vec3 vGrass;
varying vec2 vLight;
${lightPars}
// Values at the corners of the cell, over the same two triangles as the ground mesh.
float tri(vec4 c, vec2 f) { return f.x + f.y < 1. ? c.x + f.x * (c.y - c.x) + f.y * (c.z - c.x) : c.w + (1. - f.x) * (c.z - c.w) + (1. - f.y) * (c.y - c.w); }
float random(float k) { return fract(aBlade.w * 91.7 + aPlace.z * 13.37 + k * 7.13 + fract(aPlace.w * k * 3.1)); }
void main() {
  // A new place in every patch. Repeating one layout shows as rows of flowers from afar.
  vec2 f = fract(sin(vec2(dot(vec2(aBlade.w, aPlace.w), vec2(127.1, 311.7)), dot(vec2(aBlade.w, aPlace.w), vec2(269.5, 183.3))) + aBlade.xy * 6.2831853) * 43758.5453);
  vec3 root = vec3(aPlace.x + f.x * ${PATCH.toFixed(1)}, tri(aHeight, f), aPlace.y + f.y * ${PATCH.toFixed(1)});
  vec2 tile = aTile + f * ${PATCH.toFixed(1)};
  float open = tri(aOpen, f), lush = tri(aLush, f), away = distance(cameraPosition, root);
  // The same noise as the ground shader, so blades and ground agree on where the grass is and on its colour.
  float rough = .3 * (.65 * textureLod(uCloudNoise, tile / 192., 1.).r + .35 * textureLod(uCloudNoise, tile.yx / 64., 0.).r - .5);
  float grows = smoothstep(.3, .75, open + .8 * rough);
  float share = min(1., pow(${FULL.toFixed(1)} / max(away, .1), ${FALL.toFixed(2)}));
  bool head = position.z > .5;
  // Heads arrive over a much longer distance than blades.
  float size = clamp((share - aBlade.z) / ((head ? .85 : .4) * share), 0., 1.) * (1. - smoothstep(${(GRASS * 0.65).toFixed(1)}, ${GRASS.toFixed(1)}, away));
  float local = smoothstep(random(1.) * .8, random(1.) * .8 + .2, grows);
  float clump = textureLod(uCloudNoise, tile / 24., 1.).g;
  float tall = (.16 + .55 * clump + .5 * smoothstep(.5, .75, textureLod(uCloudNoise, tile.yx / 48. + .6, 2.).r) + .22 * random(2.)) * mix(.55, 1., grows) * local;
  float turn = random(3.) * 6.2831853;
  vec2 lean = vec2(cos(turn), sin(turn)), side = vec2(-lean.y, lean.x);
  float gust = textureLod(uCloudNoise, tile / 96. - uTime * vec2(.035, .02), 2.).r - .3;
  vec2 bend = lean * (.25 + .45 * random(4.)) + uWind * vec2(1., .55) * (gust * 1.6 + .25 * sin(uTime * 3.1 + random(5.) * 6.28 + tile.x));
  float t = head ? 1. : position.y;
  vec3 at = root + tall * vec3(bend.x * t * t, t * (1. - .22 * dot(bend, bend) * t), bend.y * t * t);
  vec3 toEye = cameraPosition - root;
  vec2 across = normalize(vec2(-toEye.z, toEye.x) + 1e-4);
  // Far blades turn to face the eye, so that each covers the same width.
  side = normalize(mix(side * sign(dot(side, across) + 1e-5), across, smoothstep(6., 40., away)));
  float width = .0045 * pow(share, -.62) * size * min(1., local * 4.);
  vec3 tint = mix(vec3(.72, .9, .75), vec3(1.12, 1.02, .85), clamp(.5 + 2.5 * rough + 1.5 * (lush - .3), 0., 1.));
  vec3 photo = uGrassMean * tint;
  photo = mix(vec3(dot(photo, vec3(.2126, .7152, .0722))), photo, .72) * tri(aBright, f) * clamp(1. + 1.6 * rough, .55, 1.45);
  float near = 1. - smoothstep(12., 70., away);
  vGrass = photo * mix(1.15, .4 + 1.15 * t, .35 + .65 * near) * (.8 + .45 * random(6.));
  vGrass = mix(vGrass, vGrass.g * vec3(1.15, .95, .42), .75 * step(.86, random(7.)));   // dry blades
  if (head) {
    float kind = textureLod(uCloudNoise, tile / 48. + .2, 2.).r + .3 * (random(8.) - .5);
    size *= step(.42, kind) * step(random(9.), grows) * step(.5, local);
    vec3 right = vec3(across.x, 0., across.y), up = normalize(cross(right, normalize(-toEye)) * vec3(1., sign(cross(right, normalize(-toEye)).y + 1e-5), 1.));
    at.y += .03;
    at += (right * position.x + up * position.y * .7) * .017 * pow(share, -.3) * size;
    vGrass = mix(vGrass, (kind > .56 ? vec3(.72, .70, .62) : vec3(.70, .47, .03)) * .55, smoothstep(0., .7, size));
  } else at.xz += side * position.x * width * (1. - .55 * t);
  vec3 ground = normalize(vec3(tri(aSlopeX, f), 1., tri(aSlopeZ, f)));
  vec3 bladeNormal = normalize(ground + .3 * vec3(lean.x, 0., lean.y) * near);
  // Light through the blade when looking towards the sun.
  vGrass *= 1. + .7 * near * t * pow(max(0., dot(normalize(-toEye), uSun)), 2.);
  vLight = vec2(sunAt(root + vec3(0., tall * t, 0.), away, 1.) * cloudLight(root, uSun), .35 + .65 * open);
  if (size * local <= 0.) at = root;`,
      )
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = bladeNormal;')
      .replace('#include <begin_vertex>', 'vec3 transformed = at;')
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `varying vec3 vGrass;\nvarying vec2 vLight;\n${lightPars}\nvoid main() {`,
      )
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vGrass;')
      // Both sides of a blade take the light of the meadow as a whole.
      .replace(
        '#include <normal_fragment_begin>',
        'float faceDirection = 1.;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;',
      )
      .replace(
        '#include <tonemapping_fragment>',
        'gl_FragColor = vec4(gl_FragColor.rgb * lightColour(vLight.x, vLight.y), 1.);\n#include <tonemapping_fragment>',
      )
      .replace('#include <fog_fragment>', haze)
  }
  const FIELDS = {
    aPlace: 4,
    aTile: 2,
    aHeight: 4,
    aOpen: 4,
    aLush: 4,
    aBright: 4,
    aSlopeX: 4,
    aSlopeZ: 4,
  }
  const levels = LEVELS.map((from) => {
    const g = new T.InstancedBufferGeometry(),
      kind = from < 13 ? 0 : from < 38 ? 1 : 2,
      attributes = {}
    g.setAttribute('position', position)
    g.setAttribute(
      'normal',
      position,
    ) /* replaced in the shader; three.js needs one for smooth normals */
    g.setAttribute('aBlade', blades)
    g.setIndex(indices[kind])
    for (const [k, n] of Object.entries(FIELDS))
      g.setAttribute(
        k,
        (attributes[k] = new T.InstancedBufferAttribute(new Float32Array(CAP * n), n).setUsage(
          T.DynamicDrawUsage,
        )),
      )
    const last = Math.min(PER_PATCH - 1, Math.ceil(keep(from) * PER_PATCH))
    g.setDrawRange(0, ends[last][kind])
    const mesh = new T.Mesh(g, material)
    mesh.frustumCulled = false
    scene.add(mesh)
    return { from, mesh, attributes, count: 0, triangles: ends[last][kind] / 3 }
  })
  const ball = new T.Sphere(),
    stats = { patches: 0, triangles: 0 }
  // tileAt(tx, tz) gives a ground tile of `size` metres with `seg` cells of PATCH metres.
  function update({ eye, originZ, frustum, tileAt, size, seg, time, shown }) {
    uTime.value = time
    stats.patches = stats.triangles = 0
    for (const l of levels) l.count = 0
    if (shown) {
      const n = Math.ceil(GRASS / PATCH),
        ox = Math.floor(eye.x / PATCH),
        oz = Math.floor(eye.z / PATCH),
        w = seg + 1
      let tile,
        tx = NaN,
        tz = NaN
      for (let cz = oz - n; cz <= oz + n; cz++)
        for (let cx = ox - n; cx <= ox + n; cx++) {
          const dx = (cx + 0.5) * PATCH - eye.x,
            dz = (cz + 0.5) * PATCH - eye.z,
            flat = Math.hypot(dx, dz)
          if (flat > GRASS + 3) continue
          const ux = Math.floor(cx / seg),
            uz = Math.floor(cz / seg)
          if (ux !== tx || uz !== tz) {
            tx = ux
            tz = uz
            tile = tileAt(tx, tz)
            if (!tile) throw Error(`No ground under the grass at tile ${tx},${tz}`)
          }
          const i = cx - ux * seg,
            j = cz - uz * seg,
            a = j * w + i,
            k = [a, a + 1, a + w, a + w + 1]
          const { position: p, normal: m, color: c } = tile.mesh.geometry.attributes
          if (
            Math.max(
              c.array[k[0] * 4 + 3],
              c.array[k[1] * 4 + 3],
              c.array[k[2] * 4 + 3],
              c.array[k[3] * 4 + 3],
            ) < 0.24
          )
            continue // closed forest
          const y = p.array[a * 3 + 1],
            away = Math.max(0, Math.hypot(flat, y - eye.y) - 3.6)
          if (
            away > GRASS ||
            !frustum.intersectsSphere(
              ball.set(ball.center.set((cx + 0.5) * PATCH, y + 0.4, (cz + 0.5) * PATCH - originZ), 3.8),
            )
          )
            continue
          let e = levels.length - 1
          while (levels[e].from > away) e--
          const l = levels[e],
            q = l.count++,
            at = l.attributes
          if (q === CAP) throw Error('More than ' + CAP + ' grass patches in one level')
          at.aPlace.array.set(
            [cx * PATCH, cz * PATCH - originZ, Math.floor(hash(cx, cz, 310) * 4), hash(cx, cz, 311)],
            q * 4,
          )
          at.aTile.array[q * 2] = i * PATCH
          at.aTile.array[q * 2 + 1] = j * PATCH
          for (let v = 0; v < 4; v++) {
            const o = q * 4 + v,
              r = k[v]
            at.aHeight.array[o] = p.array[r * 3 + 1]
            at.aBright.array[o] = c.array[r * 4]
            at.aLush.array[o] = c.array[r * 4 + 2]
            at.aOpen.array[o] = c.array[r * 4 + 3]
            at.aSlopeX.array[o] = m.array[r * 3] / m.array[r * 3 + 1]
            at.aSlopeZ.array[o] = m.array[r * 3 + 2] / m.array[r * 3 + 1]
          }
          stats.patches++
          stats.triangles += l.triangles
        }
    }
    for (const l of levels) {
      l.mesh.geometry.instanceCount = l.count
      l.mesh.visible = l.count > 0
      if (l.count)
        for (const a of Object.values(l.attributes)) {
          a.clearUpdateRanges()
          a.addUpdateRange(0, l.count * a.itemSize)
          a.needsUpdate = true
        }
    }
  }
  return { update, stats, levels }
}
