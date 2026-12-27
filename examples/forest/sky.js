// Sky, clouds, distance haze and cloud shadows. One tiling noise texture drives both the clouds and their shadows.
import * as T from 'three'
import { hash } from './forest_world.js'

const SIZE = 512
// Every layer repeats a whole number of times in CLOUD_PERIOD, so wrapping the offset cannot be seen.
export const CLOUD_PERIOD = 27000,
  CLOUD_BASE = 1300,
  CLOUD_DEPTH = 750 // metres
const wrap = (i, n) => ((i % n) + n) % n
// Perlin and cell noise that repeat after n cells across the texture.
function gradient(u, v, nx, ny, k) {
  const x = u * nx,
    y = v * ny,
    xi = Math.floor(x),
    yi = Math.floor(y),
    fx = x - xi,
    fy = y - yi
  const g = (i, j) => {
    const a = hash(wrap(xi + i, nx), wrap(yi + j, ny), k) * Math.PI * 2
    return Math.cos(a) * (fx - i) + Math.sin(a) * (fy - j)
  }
  const s = (t) => t * t * t * (t * (t * 6 - 15) + 10),
    a = g(0, 0),
    b = g(0, 1),
    p = s(fx)
  const top = a + p * (g(1, 0) - a)
  return 1.41 * (top + s(fy) * (b + p * (g(1, 1) - b) - top))
}
function puffs(u, v, n, k) {
  // 1 at cell centres, 0 at the borders
  const x = u * n,
    y = v * n,
    xi = Math.floor(x),
    yi = Math.floor(y)
  let d = 9
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      const cx = wrap(xi + i, n),
        cy = wrap(yi + j, n)
      d = Math.min(d, (xi + i + hash(cx, cy, k) - x) ** 2 + (yi + j + hash(cx, cy, k + 1) - y) ** 2)
    }
  return 1 - Math.min(1, Math.sqrt(d))
}
function noiseTexture() {
  const d = new Uint8Array(SIZE * SIZE * 4),
    byte = (v) => Math.max(0, Math.min(255, Math.round(v * 255)))
  for (let j = 0, o = 0; j < SIZE; j++)
    for (let i = 0; i < SIZE; i++, o += 4) {
      const u = i / SIZE,
        v = j / SIZE
      const field = 0.6 * gradient(u, v, 5, 5, 201) + 0.3 * gradient(u, v, 11, 11, 202)
      const puff = 0.55 * puffs(u, v, 14, 210) + 0.3 * puffs(u, v, 31, 212) + 0.15 * puffs(u, v, 67, 214)
      d[o] = byte(0.5 + field + 0.55 * (puff - 0.55)) // cumulus
      d[o + 1] = byte(0.6 * puffs(u, v, 23, 216) + 0.4 * puffs(u, v, 53, 218)) // fine detail
      d[o + 2] = byte(
        0.5 +
          0.6 * gradient(u, v, 3, 5, 220) +
          0.3 * gradient(u + 0.06 * gradient(u, v, 4, 4, 223), v, 5, 26, 221) +
          0.2 * gradient(u, v, 9, 71, 222),
      ) // streaks
      d[o + 3] = 255
    }
  const t = new T.DataTexture(d, SIZE, SIZE)
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.magFilter = T.LinearFilter
  t.minFilter = T.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.needsUpdate = true
  return t
}
// Rounded puffs in three dimensions, repeating in all of them. Shapes the edges of the clouds.
function detailTexture() {
  const N = 64,
    sum = new Float32Array(N ** 3)
  for (const [cells, weight, k] of [
    [5, 0.6, 230],
    [11, 0.4, 233],
  ]) {
    const spot = new Float32Array(cells ** 3 * 3)
    for (let i = 0; i < cells ** 3; i++) for (let c = 0; c < 3; c++) spot[i * 3 + c] = hash(i, c, k)
    for (let z = 0, o = 0; z < N; z++)
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++, o++) {
          const px = (x / N) * cells,
            py = (y / N) * cells,
            pz = (z / N) * cells,
            ix = Math.floor(px),
            iy = Math.floor(py),
            iz = Math.floor(pz)
          let d = 9
          for (let c = iz - 1; c <= iz + 1; c++)
            for (let b = iy - 1; b <= iy + 1; b++)
              for (let a = ix - 1; a <= ix + 1; a++) {
                const i = ((wrap(c, cells) * cells + wrap(b, cells)) * cells + wrap(a, cells)) * 3
                d = Math.min(
                  d,
                  (a + spot[i] - px) ** 2 + (b + spot[i + 1] - py) ** 2 + (c + spot[i + 2] - pz) ** 2,
                )
              }
          sum[o] += weight * (1 - Math.min(1, Math.sqrt(d)))
        }
  }
  const t = new T.Data3DTexture(
    Uint8Array.from(sum, (v) => Math.round(v * 255)),
    N,
    N,
    N,
  )
  t.format = T.RedFormat
  t.wrapS = t.wrapT = t.wrapR = T.RepeatWrapping
  t.magFilter = T.LinearFilter
  t.minFilter = T.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.unpackAlignment = 1
  t.needsUpdate = true
  return t
}

// uCloudAt: what to add to a scene position (x, z) to get its place in the cloud field.
export const skyUniforms = {
  uCloudNoise: { value: noiseTexture() },
  uCloudAt: { value: new T.Vector2() },
  uClouds: { value: 1 },
  uHaze: { value: 1 },
}
export const cloudPars = `
uniform sampler2D uCloudNoise;
uniform vec2 uCloudAt;
uniform float uClouds, uHaze;
// Height of the cloud over a point: 0 or less is clear sky, 1 a tall cloud.
float cloudTop(vec2 p, float lod) { return (textureLod(uCloudNoise, (p + uCloudAt) / 9000., lod).r - .61) * 3.2; }
// Fraction of sunlight left under the clouds.
float cloudLight(vec3 world, vec3 sun) {
  vec2 p = world.xz + sun.xz / sun.y * (${(CLOUD_BASE + 100).toFixed(1)} - world.y);
  return 1. - .6 * uClouds * smoothstep(-.05, .3, cloudTop(p, 1.5));
}
`
// Blue is scattered most, so far hills turn blue. Works on display colours, after tone mapping.
export const HAZE = [0.64, 0.76, 0.88]
export const hazeFragment = (near, far) => `
  {
    float metres = ${(near * far).toFixed(3)} / (${far.toFixed(3)} - gl_FragCoord.z * ${(far - near).toFixed(3)});
    vec3 haze = 1. - exp(-metres * vec3(.00006, .000085, .00013));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(${HAZE.join(', ')}), uHaze * max(haze, vec3(smoothstep(4500., 6900., metres))));
  }
`
// The clouds are drawn into a map of the sky (azimuth across, height up) with many steps, one strip per frame.
// The sky looks them up in the last finished map, allowing for how far the camera and the clouds have moved since.
const MAP_W = 4096,
  MAP_H = 1024,
  STRIPS = 64,
  MIDDLE = CLOUD_BASE + 250
const layout = `
vec2 toMap(vec3 ray) { return vec2(atan(ray.z, ray.x) / 6.2831853 + .5, sqrt(max(0., asin(ray.y)) / 1.5707963)); }
vec3 fromMap(vec2 uv) { float a = (uv.x - .5) * 6.2831853, h = uv.y * uv.y * 1.5707963; return vec3(cos(a) * cos(h), sin(h), sin(a) * cos(h)); }
`
const bakeFragment = `varying vec2 at;
uniform vec3 uSun, uEye;
uniform highp sampler3D uDetail;
${cloudPars}${layout}
const float BASE = ${CLOUD_BASE.toFixed(1)}, DEPTH = ${CLOUD_DEPTH.toFixed(1)};
float rise(vec2 p, float lod) { return sqrt(max(0., cloudTop(p, lod))); }
void main() {
  vec3 ray = fromMap(at), light = vec3(0.);
  float through = 1.;
  const int STEPS = 80;
  float start = (BASE - uEye.y) / max(ray.y, .004), span = min(DEPTH / max(ray.y, .004), 6000.), size = span / float(STEPS);
  float lod = clamp(max(log2(start / 9000.), log2(size / 18.)), 0., 4.), fine = clamp(log2(size / 23.), 0., 5.), finest = clamp(log2(size / 7.), 0., 6.);
  if (ray.y > .012 && start < 45000.) for (int i = 0; i < STEPS && through > .02; i++) {
    vec3 p = uEye + ray * (start + (float(i) + .5) * size);
    float y = (p.y - BASE) / DEPTH, top = rise(p.xz, lod);
    if (top <= y) continue;
    // The detail wears the upper parts more than the flat base.
    vec3 q = vec3(p.x + uCloudAt.x, p.y, p.z + uCloudAt.y);
    float detail = .68 * textureLod(uDetail, q / 1500., fine).r + .32 * textureLod(uDetail, q / 450., finest).r;
    float dense = (top - y - .95 * (1. - detail) * (.3 + .7 * y)) * smoothstep(0., .06, y);
    if (dense <= 0.) continue;
    // Cloud between here and the sun.
    float shade = 0.;
    for (int k = 1; k <= 3; k++) { vec3 a = p + uSun * (90. * float(k * k)); shade += max(0., rise(a.xz, lod) - .45 * (1. - detail) - (a.y - BASE) / DEPTH); }
    float block = 1. - exp(-min(1., dense * 2.5) * size * .02);
    vec3 lit = mix(vec3(.56, .62, .71), vec3(1.02, 1., .97), exp(-1.25 * shade) * (.62 + .38 * smoothstep(0., .6, y)) * (.8 + .2 * smoothstep(.0, .5, dense)));
    light += through * block * lit;
    through *= 1. - block;
  }
  gl_FragColor = vec4(light, through);
}`
export function createSky(radius, sunward) {
  const target = () =>
    new T.WebGLRenderTarget(MAP_W, MAP_H, {
      type: T.HalfFloatType,
      depthBuffer: false,
      wrapS: T.RepeatWrapping,
      minFilter: T.LinearFilter,
      magFilter: T.LinearFilter,
    })
  const maps = [target(), target(), target()] // shown before, shown now, being drawn
  const from = [new T.Vector3(), new T.Vector3(), new T.Vector3()] // where in the cloud field each was seen from
  const bake = new T.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      ...skyUniforms,
      uCloudAt: { value: new T.Vector2() },
      uSun: { value: sunward },
      uEye: { value: new T.Vector3() },
      uDetail: { value: detailTexture() },
    },
    vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: bakeFragment,
  })
  const stage = new T.Scene(),
    eye = new T.Camera(),
    sheet = new T.Mesh(new T.PlaneGeometry(2, 2), bake)
  sheet.frustumCulled = false
  stage.add(sheet)
  const uniforms = {
    ...skyUniforms,
    uSun: { value: sunward },
    uEye: { value: new T.Vector3() },
    uOld: { value: null },
    uNew: { value: null },
    uOldFrom: { value: new T.Vector3() },
    uNewFrom: { value: new T.Vector3() },
    uBlend: { value: 1 },
  }
  const mesh = new T.Mesh(
    new T.SphereGeometry(radius, 48, 32),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms,
      // At the far plane and drawn last, so only the visible part of the sky costs anything.
      vertexShader:
        'varying vec3 d; void main() { d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); gl_Position.z = gl_Position.w; }',
      fragmentShader: `varying vec3 d;
uniform vec3 uSun, uEye, uOldFrom, uNewFrom;
uniform sampler2D uOld, uNew;
uniform float uBlend;
${cloudPars}${layout}
// from: movement of the eye through the cloud field since the map was drawn, and the height it was drawn from.
vec4 clouds(sampler2D map, vec3 from, vec3 ray) {
  float t = (${MIDDLE.toFixed(1)} - uEye.y) / ray.y;
  return textureLod(map, toMap(normalize(vec3(ray.x * t + from.x, ${MIDDLE.toFixed(1)} - from.y, ray.z * t + from.z))), 0.);
}
void main() {
  vec3 ray = normalize(d);
  float up = max(0., ray.y), toSun = max(0., dot(ray, uSun));
  vec3 colour = mix(vec3(${HAZE.join(', ')}) + vec3(.08, .06, .04), vec3(.17, .36, .66), pow(min(1., up * 1.5), .55));
  colour += vec3(1., .85, .6) * (.12 * pow(toSun, 8.) + .25 * pow(toSun, 120.));
  if (uClouds > 0. && ray.y > .012) {
    float high = (5200. - uEye.y) / ray.y;
    float streaks = textureLod(uCloudNoise, (uEye.xz + ray.xz * high + uCloudAt) / 27000., clamp(log2(high / 26000.), 0., 5.) + 1.).b;
    colour = mix(colour, vec3(.95, .97, 1.), .3 * smoothstep(.5, 1., streaks) * smoothstep(.03, .22, ray.y));
    vec4 c = mix(clouds(uOld, uOldFrom, ray), clouds(uNew, uNewFrom, ray), uBlend);
    float clear = smoothstep(6000., 42000., (${CLOUD_BASE.toFixed(1)} - uEye.y) / ray.y);   // distant clouds sink into the haze
    colour = mix(colour, colour * c.a + c.rgb, 1. - clear);
  }
  gl_FragColor = vec4(colour, 1.);
}`,
    }),
  )
  mesh.renderOrder = 10
  mesh.frustumCulled = false
  let strip = 0,
    drawn = false
  const nearest = (v) => v - CLOUD_PERIOD * Math.round(v / CLOUD_PERIOD)
  function draw(renderer, first, count) {
    const w = MAP_W / STRIPS
    maps[2].scissorTest = true
    maps[2].scissor.set(first * w, 0, count * w, MAP_H)
    const clear = renderer.autoClear
    renderer.autoClear = false
    renderer.setRenderTarget(maps[2])
    renderer.render(stage, eye)
    renderer.setRenderTarget(null)
    renderer.autoClear = clear
  }
  // Call once per frame with the eye in scene coordinates. whole = draw a complete map now.
  mesh.userData.update = (renderer, position, whole) => {
    const at = skyUniforms.uCloudAt.value,
      x = position.x + at.x,
      z = position.z + at.y
    if (!skyUniforms.uClouds.value) {
      drawn = false
      return
    }
    if (whole || !drawn) strip = 0
    if (strip === 0) {
      from[2].set(x, position.y, z)
      bake.uniforms.uEye.value.copy(position)
      bake.uniforms.uCloudAt.value.copy(at)
    }
    const count = whole || !drawn ? STRIPS : 1
    draw(renderer, strip, count)
    strip += count
    if (strip === STRIPS) {
      strip = 0
      maps.push(maps.shift())
      from.push(from.shift())
      // After the rotation the finished map is second. A whole draw has nothing to fade from.
      if (count === STRIPS) {
        uniforms.uBlend.value = 1
      } else uniforms.uBlend.value = 0
      drawn = true
    } else uniforms.uBlend.value = Math.min(1, uniforms.uBlend.value + 1 / (STRIPS - 2))
    uniforms.uEye.value.copy(position)
    uniforms.uOld.value = maps[0].texture
    uniforms.uNew.value = maps[1].texture
    uniforms.uOldFrom.value.set(nearest(x - from[0].x), from[0].y, nearest(z - from[0].z))
    uniforms.uNewFrom.value.set(nearest(x - from[1].x), from[1].y, nearest(z - from[1].z))
  }
  return mesh
}
