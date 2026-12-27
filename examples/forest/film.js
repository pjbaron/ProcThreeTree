// Film mode: a planned camera move and a finishing pass with sunbeams.
// ?film=fly|walk&x=&z=&deg=&len=&sec=  start, compass heading (0 looks along -z), metres and seconds
import * as T from 'three'
import { ground } from './forest_world.js'

const STEP = 2 // metres between points of the path
export function planPath(q, treesNear, bushesNear, low) {
  const number = (name) => {
    if (!q.has(name) || !Number.isFinite(+q.get(name))) throw Error('film needs a number for ' + name)
    return +q.get(name)
  }
  const fly = q.get('film') === 'fly',
    seconds = number('sec'),
    length = number('len'),
    angle = (number('deg') * Math.PI) / 180,
    clear = +(q.get('clear') ?? 16),
    pitch = +(q.get('pitch') ?? (fly ? -7 : 0)) * (Math.PI / 180),
    pan = +(q.get('pan') ?? 0) * (Math.PI / 180)
  const ahead = fly ? 160 : 14,
    n = Math.ceil((length + ahead) / STEP) + 20,
    curve = fly ? 130 : 5,
    wave = fly ? 900 : 90
  let points = []
  for (let i = -10; i < n; i++) {
    const d = i * STEP,
      side = curve * Math.sin((d / wave) * Math.PI * 2)
    points.push([
      number('x') + Math.sin(angle) * d + Math.cos(angle) * side,
      number('z') - Math.cos(angle) * d + Math.sin(angle) * side,
    ])
  }
  const smooth = (values, sigma) => {
    const reach = Math.ceil((sigma * 3) / STEP)
    return values.map((_, i) => {
      let sum = 0,
        weight = 0
      for (let k = -reach; k <= reach; k++) {
        const w = Math.exp(-((k * STEP) ** 2) / (2 * sigma * sigma))
        sum += w * values[Math.max(0, Math.min(values.length - 1, i + k))]
        weight += w
      }
      return sum / weight
    })
  }
  if (!fly)
    // Bend the path around trunks and bushes, then straighten it, many times.
    for (let pass = 0; pass < 160; pass++) {
      points = points.map(([x, z]) => {
        for (const [list, room] of [
          [treesNear(x, z, 5), 2.5],
          [bushesNear(x, z, 4), 0],
        ])
          for (const t of list) {
            const need = room ? room * Math.max(0.9, t.scale) : low(t),
              dx = x - t.x,
              dz = z - t.z,
              d = Math.hypot(dx, dz) || 0.01
            if (d < need) {
              x += (dx / d) * (need - d) * 0.6
              z += (dz / d) * (need - d) * 0.6
            }
          }
        return [x, z]
      })
      if (pass < 150) {
        const xs = smooth(
            points.map((p) => p[0]),
            2.2,
          ),
          zs = smooth(
            points.map((p) => p[1]),
            2.2,
          )
        points = points.map((_, i) => [xs[i], zs[i]])
      }
    }
  const xs = smooth(
      points.map((p) => p[0]),
      fly ? 20 : 1.8,
    ),
    zs = smooth(
      points.map((p) => p[1]),
      fly ? 20 : 1.8,
    )
  let closest = Infinity
  if (!fly)
    xs.forEach((x, i) => {
      for (const t of treesNear(x, zs[i], 6))
        closest = Math.min(closest, Math.hypot(t.x - x, t.z - zs[i]) / t.scale)
    })
  let ys = xs.map((x, i) => {
    let y = ground(x, zs[i])
    if (fly)
      for (const t of treesNear(x, zs[i], 30))
        y = Math.max(y, t.top - 0.3 * Math.hypot(t.x - x, t.z - zs[i]))
    return y
  })
  ys = smooth(ys, fly ? 45 : 2.5).map((y) => y + (fly ? clear : 1.68))
  const read = (values, d) => {
    // Cubic through the points, so speed and direction have no steps.
    const f = d / STEP + 10,
      i = Math.max(1, Math.min(values.length - 3, Math.floor(f))),
      t = f - i,
      [a, b, c, e] = values.slice(i - 1, i + 3)
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - e + t * (3 * (b - c) + e - a)))
  }
  return {
    fly,
    seconds,
    closest,
    at(time) {
      const u = Math.max(0, Math.min(1, time / seconds)),
        d = u * length,
        x = read(xs, d),
        z = read(zs, d)
      let dx = 0,
        dz = 0,
        dy = 0
      for (let k = 1; k <= 8; k++) {
        const e = d + (ahead * k) / 8
        dx += read(xs, e) - x
        dz += read(zs, e) - z
        dy += read(ys, e) - read(ys, d)
      }
      const slope = Math.atan2(dy, Math.hypot(dx, dz)),
        walk = fly ? 0 : 1,
        step = time * Math.PI * 1.75
      return {
        x,
        z,
        y: read(ys, d) + walk * 0.012 * Math.sin(step * 2),
        yaw:
          Math.atan2(-dx, -dz) -
          pan * Math.sin(u * Math.PI * 2) +
          walk * (0.05 * Math.sin(time * 0.23) + 0.02 * Math.sin(time * 0.61) + 0.0012 * Math.sin(step)),
        pitch: pitch + slope * (fly ? 0.45 : 0.6) + walk * 0.02 * Math.sin(time * 0.31),
      }
    },
  }
}

// Draws the scene larger than the screen, adds light scattered between the trees, then scales it down.
export function createFinish(renderer, camera, lightUniforms, { beams, scale, warm }) {
  let full, half
  const uniforms = {
    ...lightUniforms,
    uScene: { value: null },
    uDepth: { value: null },
    uBeams: { value: null },
    uInverse: { value: new T.Matrix4() },
    uCamera: { value: new T.Matrix4() },
    uStrength: { value: beams },
    uGlow: { value: new T.Vector3(...warm) },
    uPixel: { value: new T.Vector2() },
  }
  const vertexShader =
    'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0., 1.); }'
  const make = (fragmentShader) =>
    new T.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms,
      vertexShader,
      fragmentShader,
    })
  const march = make(`varying vec2 at;
uniform highp sampler2D uDepth;
uniform highp sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix, uInverse, uCamera;
uniform vec3 uSun;
void main() {
  vec4 p = uInverse * vec4(at * 2. - 1., texture2D(uDepth, at).r * 2. - 1., 1.);
  vec3 view = p.xyz / p.w;
  float reach = min(length(view), 85.);
  vec3 ray = mat3(uCamera) * normalize(view), eye = uCamera[3].xyz;
  // A 4 x 4 pattern of starting points, removed by the 4 x 4 blur afterwards.
  ivec2 c = ivec2(gl_FragCoord.xy) & 3;
  int m = c.x ^ c.y;
  float start = (float(((m & 1) << 3) | ((c.y & 1) << 2) | (m & 2) | ((c.y & 2) >> 1)) + .5) / 16., sum = 0.;
  const int STEPS = 28;
  for (int i = 0; i < STEPS; i++) {
    float t = (float(i) + start) / float(STEPS), d = reach * t;
    vec3 s = (uShadowMatrix * vec4(eye + ray * d, 1.)).xyz;
    bool inside = all(greaterThan(s.xy, vec2(.01))) && all(lessThan(s.xy, vec2(.99)));
    sum += (inside ? texture(uShadowMap, s) : 0.) * exp(-d * .012);
  }
  float g = .62, a = dot(ray, uSun);
  float phase = .16 + (1. - g * g) / pow(1. + g * g - 2. * g * a, 1.5) * .3;
  gl_FragColor = vec4(vec3(sum / float(STEPS) * reach / 85. * phase), 1.);
}`)
  const join = make(`varying vec2 at;
uniform sampler2D uScene, uBeams;
uniform vec2 uPixel;
uniform vec3 uGlow;
uniform float uStrength;
void main() {
  vec3 c = texture2D(uScene, at).rgb;
  float b = 0.;
  if (uStrength > 0.) for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) b += texture2D(uBeams, at + (vec2(x, y) - 1.5) * uPixel).r / 16.;
  c = 1. - (1. - c) * (1. - min(vec3(.85), uGlow * b * uStrength));
  vec2 v = at - .5;
  c *= 1. - .32 * dot(v, v);
  // Hides steps between shades in the sky.
  c += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5) / 255.;
  gl_FragColor = vec4(c, 1.);
}`)
  const stage = new T.Scene(),
    flat = new T.Camera(),
    sheet = new T.Mesh(new T.PlaneGeometry(2, 2), march)
  sheet.frustumCulled = false
  stage.add(sheet)
  return {
    resize(w, h) {
      full?.dispose()
      half?.dispose()
      const W = Math.round(w * scale),
        H = Math.round(h * scale)
      full = new T.WebGLRenderTarget(W, H, {
        samples: 4,
        type: T.HalfFloatType,
        colorSpace: T.SRGBColorSpace,
        depthTexture: new T.DepthTexture(W, H, T.FloatType),
      })
      full.isXRRenderTarget = true // makes three.js tone map here as it does on the screen
      half = new T.WebGLRenderTarget(w >> 1, h >> 1, { type: T.HalfFloatType, depthBuffer: false })
      uniforms.uScene.value = full.texture
      uniforms.uDepth.value = full.depthTexture
      uniforms.uBeams.value = half.texture
      uniforms.uPixel.value.set(1 / (w >> 1), 1 / (h >> 1))
    },
    render(scene) {
      renderer.setRenderTarget(full)
      renderer.render(scene, camera)
      uniforms.uInverse.value.copy(camera.projectionMatrixInverse)
      uniforms.uCamera.value.copy(camera.matrixWorld)
      if (beams) {
        sheet.material = march
        renderer.setRenderTarget(half)
        renderer.render(stage, flat)
      }
      sheet.material = join
      renderer.setRenderTarget(null)
      renderer.render(stage, flat)
    },
  }
}
