// Treetops past the last impostors: one small upright card per tree, standing in the canopy surface.
import * as T from 'three'
import { cloudPars } from './sky.js'

export const CROWNS = 2800,
  CROWN_FADE = 400 // metres
export function crownMaterial({ lightUniforms, haze, from, edge }) {
  return new T.ShaderMaterial({
    side: T.DoubleSide,
    uniforms: { ...lightUniforms },
    vertexShader: `attribute vec4 aCrown, aLook; attribute vec3 aSize;
varying vec2 at; varying vec3 look, base, facing; varying float away, conifer, seed;
void main() {
  base = (modelMatrix * vec4(aCrown.xyz, 1.)).xyz;
  vec3 toEye = cameraPosition - base; away = length(toEye);
  vec2 right = normalize(vec2(toEye.z, -toEye.x));
  at = position.xy; look = aLook.rgb; conifer = aLook.a; seed = aCrown.w;
  facing = vec3(normalize(toEye.xz), 0.).xzy;
  vec3 p = base + vec3(right.x, 0., right.y) * at.x * aSize.x + vec3(0., mix(aSize.y, aSize.z, at.y * .5 + .5), 0.);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`,
    fragmentShader: `varying vec2 at; varying vec3 look, base, facing; varying float away, conifer, seed;
uniform vec3 uSun;
${cloudPars}
void main() {
  float lodNoise = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(.06711056, .00583715))));
  if (lodNoise < (${from.toFixed(1)} - away) / ${edge.toFixed(1)} || lodNoise >= (${CROWNS.toFixed(1)} - away) / ${CROWN_FADE.toFixed(1)}) discard;
  float up = at.y * .5 + .5, turn = atan(at.y, at.x), bumps = .07 * sin(turn * 5. + seed * 40.) + .05 * sin(turn * 11. + seed * 90.);
  float edge = conifer > .5 ? abs(at.x) - (1. - up) * (.8 + .25 * sin(up * 40. + seed * 30.)) - .03 : length(at) - .9 - bumps;
  if (edge > 0.) discard;
  // Lit as a rounded crown: the sun side and the top are bright, the foot sinks into the shade of its neighbours.
  vec3 right = vec3(facing.z, 0., -facing.x);
  float bulge = sqrt(max(0., 1. - dot(at, at) * .8));
  vec3 n = conifer > .5 ? normalize(right * at.x * 1.6 + vec3(0., .45, 0.) + facing * .8) : normalize(right * at.x + vec3(0., at.y, 0.) + facing * bulge);
  float sun = smoothstep(-.6, .9, dot(n, uSun)) * smoothstep(.0, .75, up) * cloudLight(base, uSun);
  vec3 colour = look * mix(vec3(.23, .28, .35), vec3(1.12, 1.05, .93), sun) * mix(.4, 1., up);
  gl_FragColor = vec4(mix(vec3(dot(colour, vec3(.2126, .7152, .0722))), colour, .8), 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  ${haze}
}`,
  })
}
const card = new T.PlaneGeometry(2, 2)
export function crownMesh(trees, species, isConifer, x, z, size, material) {
  const n = trees.length,
    crown = new Float32Array(n * 4),
    look = new Float32Array(n * 4),
    extent = new Float32Array(n * 3)
  let low = Infinity,
    high = -Infinity
  trees.forEach((t, i) => {
    const p = species[t.s],
      shade = t.shade * t.shade
    crown.set([t.x - x, t.y, t.z - z, t.yaw / 6.2832], i * 4)
    look.set([p.colour[0] * shade, p.colour[1] * shade, p.colour[2] * shade, +isConifer(t.s)], i * 4)
    extent.set([p.wide * t.scale, (p.crownY - p.crownHalf) * t.scale, p.top * t.scale], i * 3)
    low = Math.min(low, t.y)
    high = Math.max(high, t.top)
  })
  const g = new T.InstancedBufferGeometry()
  g.setIndex(card.index)
  g.setAttribute('position', card.attributes.position)
  g.setAttribute('aCrown', new T.InstancedBufferAttribute(crown, 4))
  g.setAttribute('aLook', new T.InstancedBufferAttribute(look, 4))
  g.setAttribute('aSize', new T.InstancedBufferAttribute(extent, 3))
  g.instanceCount = n
  g.boundingSphere = n
    ? new T.Sphere(
        new T.Vector3(size / 2, (low + high) / 2, size / 2),
        Math.hypot(size * 0.75, (high - low) / 2 + 10),
      )
    : new T.Sphere(new T.Vector3(), 0)
  const mesh = new T.Mesh(g, material)
  mesh.visible = n > 0
  return mesh
}
