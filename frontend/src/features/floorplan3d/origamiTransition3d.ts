import * as THREE from 'three'
import type { FloorPlanSnapshot, TimeOfDay } from '../../types/smarthome'
import { BLUEPRINT_THEMES } from './blueprintCanvas3d'
import { cmToWorld, visibleBounds } from './sceneHelpers'

/**
 * Rigid paper-fold spring settle (~1.5% crisp crease snap, zero squash/stretch).
 */
export function easeFold(u: number): number {
  const c = THREE.MathUtils.clamp(u, 0, 1)
  if (c <= 0) return 0
  if (c >= 1) return 1
  const base = 1 - Math.pow(1 - c, 3.2)
  const snap = Math.sin(c * Math.PI * 1.15) * Math.pow(1 - c, 2.2) * 0.042
  return THREE.MathUtils.clamp(base + snap, 0, 1.015)
}

export function rangeProgress(t: number, start: number, end: number): number {
  if (end <= start) return t >= end ? 1 : 0
  return THREE.MathUtils.clamp((t - start) / (end - start), 0, 1)
}

export interface OrigamiShaderController {
  setTheme: (timeOfDay: TimeOfDay) => void
  setState: (paperWeight: number, wavePos: number, creaseOpacity: number) => void
  dispose: () => void
}

const VERT_WORLD_INJECT = `
vec4 introWp = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  introWp = instanceMatrix * introWp;
#endif
vIntroPos = ( modelMatrix * introWp ).xyz;
`

const FRAG_COMMON_INJECT = `
uniform float uIntroPaper;
uniform float uIntroWave;
uniform vec2 uIntroWaveOrigin;
uniform vec2 uIntroWaveDir;
uniform float uIntroWaveSpan;
uniform vec3 uIntroClayColor;
uniform vec3 uIntroWaveInk;
uniform vec3 uIntroWaveGlow;
uniform vec3 uIntroCreaseInk;
varying vec3 vIntroPos;
`

const FRAG_COLOR_INJECT = `
float introDist = dot(vIntroPos.xz - uIntroWaveOrigin, uIntroWaveDir) / max(uIntroWaveSpan, 0.1);
float introRipple = sin(vIntroPos.x * 2.35 + vIntroPos.z * 1.95) * 0.024
                  + sin(vIntroPos.x * 5.10 - vIntroPos.z * 4.25) * 0.010;
float introD = introDist + introRipple;
float introMatReveal = 1.0 - smoothstep(uIntroWave - 0.06, uIntroWave + 0.018, introD);
float introPaperW = clamp(uIntroPaper * (1.0 - introMatReveal), 0.0, 1.0);
float introHeightGrad = mix(0.90, 1.03, clamp(vIntroPos.y / 1.65, 0.0, 1.0));
diffuseColor.rgb = mix(diffuseColor.rgb, uIntroClayColor * introHeightGrad, introPaperW);
`

const FRAG_DITHER_INJECT = `
if (introPaperW > 0.005) {
  float clayLuma = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
  vec2 hatchCoord = (vIntroPos.xz + vec2(vIntroPos.y * 0.85, -vIntroPos.y * 0.65)) * 16.5;
  float h1 = hatchCoord.x + hatchCoord.y;
  float h2 = hatchCoord.x - hatchCoord.y;
  float w1 = max(fwidth(h1), 0.001);
  float w2 = max(fwidth(h2), 0.001);
  float line1 = 1.0 - smoothstep(0.08, 0.16 + w1 * 0.85, abs(fract(h1) - 0.5));
  float line2 = 1.0 - smoothstep(0.08, 0.16 + w2 * 0.85, abs(fract(h2) - 0.5));
  float hatch1 = line1 * smoothstep(0.58, 0.25, clayLuma) * 0.34;
  float hatch2 = line2 * smoothstep(0.34, 0.12, clayLuma) * 0.26;
  float hatch = clamp(hatch1 + hatch2, 0.0, 0.50) * introPaperW;
  gl_FragColor.rgb = mix(gl_FragColor.rgb, uIntroCreaseInk, hatch);
}
float introWaveGate = smoothstep(0.015, 0.10, uIntroPaper)
                    * smoothstep(-0.10, 0.03, uIntroWave)
                    * (1.0 - smoothstep(1.06, 1.24, uIntroWave));
float introInkBleed = exp(-pow((introD - (uIntroWave + 0.028)) * 28.0, 2.0)) * introWaveGate;
float introGlowLine = exp(-pow((introD - uIntroWave) * 52.0, 2.0)) * introWaveGate;
gl_FragColor.rgb = mix(gl_FragColor.rgb, uIntroWaveInk, clamp(introInkBleed * 0.55, 0.0, 0.60));
gl_FragColor.rgb += uIntroWaveGlow * introGlowLine * 0.90;
`

/**
 * Patches all opaque PBR materials inside roots with a shared clay-and-ink
 * materialization wavefront shader and attaches 42° crease ink outlines.
 */
export function attachOrigamiClayAndEdges(
  roots: THREE.Object3D[],
  plan: FloorPlanSnapshot,
  guest: boolean,
  initialTimeOfDay: TimeOfDay,
): OrigamiShaderController {
  const bounds = visibleBounds(plan, guest)
  const origin = cmToWorld(plan, bounds.left - 30, bounds.top - 30)
  const far = cmToWorld(plan, bounds.right + 30, bounds.bottom + 30)
  const waveDir = new THREE.Vector2(far.x - origin.x, far.z - origin.z)
  const waveSpan = Math.max(0.5, waveDir.length())
  waveDir.divideScalar(waveSpan)

  const theme0 = BLUEPRINT_THEMES[initialTimeOfDay]
  const sharedUniforms = {
    uIntroPaper: { value: 0.0 },
    uIntroWave: { value: 1.5 },
    uIntroWaveOrigin: { value: new THREE.Vector2(origin.x, origin.z) },
    uIntroWaveDir: { value: waveDir },
    uIntroWaveSpan: { value: waveSpan },
    uIntroClayColor: { value: new THREE.Color(theme0.clayColor) },
    uIntroWaveInk: { value: new THREE.Color(theme0.waveInk) },
    uIntroWaveGlow: { value: new THREE.Color(theme0.waveGlow) },
    uIntroCreaseInk: { value: new THREE.Color(theme0.creaseInk) },
  }

  const creaseUniforms = {
    uCreaseOpacity: { value: 0.0 },
    uCreaseColor: { value: new THREE.Color(theme0.creaseInk) },
    uIntroPaper: sharedUniforms.uIntroPaper,
    uIntroWave: sharedUniforms.uIntroWave,
    uIntroWaveOrigin: sharedUniforms.uIntroWaveOrigin,
    uIntroWaveDir: sharedUniforms.uIntroWaveDir,
    uIntroWaveSpan: sharedUniforms.uIntroWaveSpan,
  }

  const creaseMat = new THREE.ShaderMaterial({
    uniforms: creaseUniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec3 vIntroPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vIntroPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
        gl_Position.z -= 0.00045 * gl_Position.w;
      }
    `,
    fragmentShader: `
      uniform float uCreaseOpacity;
      uniform vec3 uCreaseColor;
      uniform float uIntroPaper;
      uniform float uIntroWave;
      uniform vec2 uIntroWaveOrigin;
      uniform vec2 uIntroWaveDir;
      uniform float uIntroWaveSpan;
      varying vec3 vIntroPos;
      void main() {
        if (uCreaseOpacity <= 0.004) discard;
        float introDist = dot(vIntroPos.xz - uIntroWaveOrigin, uIntroWaveDir) / max(uIntroWaveSpan, 0.1);
        float introRipple = sin(vIntroPos.x * 2.35 + vIntroPos.z * 1.95) * 0.024;
        float matReveal = 1.0 - smoothstep(uIntroWave - 0.05, uIntroWave + 0.02, introDist + introRipple);
        float alpha = uCreaseOpacity * clamp(uIntroPaper * (1.0 - matReveal), 0.0, 1.0);
        if (alpha <= 0.005) discard;
        gl_FragColor = vec4(uCreaseColor, alpha);
        #include <colorspace_fragment>
      }
    `,
  })

  const patched = new Set<THREE.Material>()
  const edgeGeometries: THREE.EdgesGeometry[] = []
  const edgeLines: THREE.LineSegments[] = []
  const tempSize = new THREE.Vector3()

  const patchMaterial = (material: THREE.Material) => {
    if (patched.has(material)) return
    if (!(material instanceof THREE.MeshStandardMaterial)) return
    if (material.transparent || material.colorWrite === false || material.opacity < 0.99) return
    patched.add(material)

    const prevCompile = material.onBeforeCompile
    const prevKey = material.customProgramCacheKey?.bind(material)
    material.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|auraOrigamiClayV1`
    material.onBeforeCompile = (shader, renderer) => {
      prevCompile.call(material, shader, renderer)
      Object.assign(shader.uniforms, sharedUniforms)

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vIntroPos;`)
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\n${VERT_WORLD_INJECT}`)

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAG_COMMON_INJECT}`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAG_COLOR_INJECT}`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.90, introPaperW);`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\nmetalnessFactor *= (1.0 - introPaperW);`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance *= (1.0 - introPaperW * 0.96);`)
        .replace('#include <dithering_fragment>', `${FRAG_DITHER_INJECT}\n#include <dithering_fragment>`)
    }
    material.needsUpdate = true
  }

  for (const root of roots) {
    const meshes: THREE.Mesh[] = []
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry && obj.visible) meshes.push(obj)
    })
    for (const mesh of meshes) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      let hasOpaquePbr = false
      for (const mat of mats) {
        if (mat instanceof THREE.MeshStandardMaterial && !mat.transparent && mat.colorWrite !== false && mat.opacity >= 0.99) {
          patchMaterial(mat)
          hasOpaquePbr = true
        }
      }
      if (!hasOpaquePbr) continue

      // Attach 42°-filtered architectural crease ink lines (skip sub-14cm micro-props)
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
      const bbox = mesh.geometry.boundingBox
      if (!bbox) continue
      bbox.getSize(tempSize)
      const maxDim = Math.max(tempSize.x * Math.abs(mesh.scale.x), tempSize.y * Math.abs(mesh.scale.y), tempSize.z * Math.abs(mesh.scale.z))
      if (maxDim < 0.14) continue

      const edgesGeo = new THREE.EdgesGeometry(mesh.geometry, 42)
      const lines = new THREE.LineSegments(edgesGeo, creaseMat)
      lines.raycast = () => {}
      lines.renderOrder = 2
      lines.visible = false
      mesh.add(lines)
      edgeGeometries.push(edgesGeo)
      edgeLines.push(lines)
    }
  }

  return {
    setTheme(timeOfDay) {
      const theme = BLUEPRINT_THEMES[timeOfDay]
      sharedUniforms.uIntroClayColor.value.set(theme.clayColor)
      sharedUniforms.uIntroWaveInk.value.set(theme.waveInk)
      sharedUniforms.uIntroWaveGlow.value.set(theme.waveGlow)
      sharedUniforms.uIntroCreaseInk.value.set(theme.creaseInk)
      creaseUniforms.uCreaseColor.value.set(theme.creaseInk)
    },
    setState(paperWeight, wavePos, creaseOpacity) {
      sharedUniforms.uIntroPaper.value = paperWeight
      sharedUniforms.uIntroWave.value = wavePos
      creaseUniforms.uCreaseOpacity.value = creaseOpacity
      const showLines = paperWeight > 0.01 && creaseOpacity > 0.01 && wavePos < 1.22
      for (const line of edgeLines) line.visible = showLines
    },
    dispose() {
      for (const line of edgeLines) line.parent?.remove(line)
      for (const geo of edgeGeometries) geo.dispose()
      creaseMat.dispose()
    },
  }
}
