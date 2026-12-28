import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import type { FloorPlanSnapshot, Point, Room, TimeOfDay } from '../../types/smarthome'
import type { FloorTextureKey } from '../floorplan/pbrAssets'
import type { Bounds } from '../floorplan/furnitureGeometry'

export { designWindows } from '../floorplan/furnitureGeometry'
export { roomFloorAssetKey } from '../floorplan/pbrAssets'

type PlanSize = Pick<FloorPlanSnapshot, 'width_cm' | 'height_cm'>
export type { FloorTextureKey }

const FLOOR_FALLBACK_COLORS: Record<FloorTextureKey, string> = {
  floor_oak: '#e2d0b4',
  floor_carpet: '#e6dccb',
  floor_tile: '#e3dfd7',
}

export function cmToWorld(plan: PlanSize, x: number, z: number, y = 0) {
  return new THREE.Vector3((x - plan.width_cm / 2) / 100, y, (z - plan.height_cm / 2) / 100)
}

export function polygonBounds(points: Point[]): Bounds {
  return {
    left: Math.min(...points.map(({ x_cm }) => x_cm)),
    right: Math.max(...points.map(({ x_cm }) => x_cm)),
    top: Math.min(...points.map(({ y_cm }) => y_cm)),
    bottom: Math.max(...points.map(({ y_cm }) => y_cm)),
  }
}

export function visibleBounds(plan: FloorPlanSnapshot, guest: boolean): Bounds {
  return guest
    ? polygonBounds(plan.rooms.flatMap(({ polygon }) => polygon))
    : { left: 0, right: plan.width_cm, top: 0, bottom: plan.height_cm }
}

export function containsPoint(polygon: Point[], x: number, z: number) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]
    const b = polygon[j]
    if ((a.y_cm > z) !== (b.y_cm > z) && x < a.x_cm + (b.x_cm - a.x_cm) * (z - a.y_cm) / (b.y_cm - a.y_cm)) {
      inside = !inside
    }
  }
  return inside
}

export function coversPoint(polygon: Point[], x: number, y: number) {
  return containsPoint(polygon, x, y) || polygon.some((a, index) => {
    const b = polygon[(index + 1) % polygon.length]
    const dx = b.x_cm - a.x_cm
    const dy = b.y_cm - a.y_cm
    const along = (x - a.x_cm) * dx + (y - a.y_cm) * dy
    return along >= 0 && along <= dx * dx + dy * dy
      && Math.abs((x - a.x_cm) * dy - (y - a.y_cm) * dx) < 1e-6
  })
}

export function roomAt(rooms: Room[], x: number, y: number) {
  const containing = rooms.find(({ polygon }) => containsPoint(polygon, x, y))
  if (containing) return containing

  let nearest: Room | undefined
  let nearestDistance = Infinity
  for (const room of rooms) {
    const { polygon } = room
    let area = 0
    let cx = 0
    let cy = 0
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]
      const b = polygon[(i + 1) % polygon.length]
      const cross = a.x_cm * b.y_cm - b.x_cm * a.y_cm
      area += cross
      cx += (a.x_cm + b.x_cm) * cross
      cy += (a.y_cm + b.y_cm) * cross
    }
    const distance = coversPoint(polygon, x, y) ? 0 : Math.hypot(x - cx / (3 * area), y - cy / (3 * area))
    if (distance < nearestDistance) {
      nearest = room
      nearestDistance = distance
    }
  }
  return nearest
}

export function floorGeometry(plan: PlanSize, polygon: Point[]) {
  const shape = new THREE.Shape(polygon.map(({ x_cm, y_cm }) =>
    new THREE.Vector2(x_cm / 100, -y_cm / 100),
  ))
  const geometry = new THREE.ShapeGeometry(shape)
  geometry.rotateX(-Math.PI / 2)
  geometry.translate(-plan.width_cm / 200, 0, -plan.height_cm / 200)
  return geometry
}

// Keep a slow model or texture from changing shaders in the middle of a fold.
export class SceneAssets {
  private pending = 0
  private readonly deadline = performance.now() + 4000
  private frozen = false
  private readonly deferred: (() => void)[] = []

  load<T>(request: Promise<T>, apply: (value: T) => void, report: (error: unknown) => void) {
    this.pending++
    void request.then((value) => {
      this.pending--
      if (this.frozen) this.deferred.push(() => apply(value))
      else apply(value)
    }, (error) => {
      this.pending--
      report(error)
    })
  }

  get waiting() {
    return this.pending > 0 && performance.now() < this.deadline
  }

  freeze() {
    this.frozen = true
  }

  resume() {
    this.frozen = false
    for (const apply of this.deferred) apply()
    this.deferred.length = 0
  }
}

// Each texture is shared by the rooms of one renderer and disposed with that renderer.
export function createFloorTextureCache(assets: SceneAssets, onLoad: (key: FloorTextureKey, texture: THREE.Texture) => void) {
  const loader = new THREE.ImageLoader()
  const textures = new Map<FloorTextureKey, THREE.Texture>()
  return (key: FloorTextureKey) => {
    const cached = textures.get(key)
    if (cached) return cached
    const texture: THREE.Texture = canvasTexture(2, 2, (context) => {
      context.fillStyle = FLOOR_FALLBACK_COLORS[key]
      context.fillRect(0, 0, 2, 2)
    })
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.anisotropy = 8
    textures.set(key, texture)

    let active = true
    const deactivate = () => { active = false }
    texture.addEventListener('dispose', deactivate)
    assets.load(loader.loadAsync(`/assets/${key}.png`), (image) => {
      if (!active) return
      texture.removeEventListener('dispose', deactivate)
      // Release the fallback's immutable GPU storage before uploading the full-size image.
      texture.dispose()
      texture.image = image
      texture.needsUpdate = true
      onLoad(key, texture)
    }, (error) => {
      if (active) console.warn('地板贴图加载失败，保留基础颜色', key, error)
    })
    return texture
  }
}

export const TIME_OF_DAY_PRESETS = {
  morning: {
    sunPosition: [-9.5, 5.2, -4.8], sunColor: '#f2f9ff', sunIntensity: 2.25,
    fillColor: '#d7eaff', fillIntensity: 0.42, hemiSky: '#d6f0ff', hemiGround: '#a8b8c8',
    hemiIntensity: 0.58, envIntensity: 0.78, sunbeamTint: '#e2f5ff', sunbeamGain: 0.08, lampBoost: 0.85, exposure: 1.02,
  },
  afternoon: {
    sunPosition: [-7.4, 8.2, -4.6], sunColor: '#fff4e0', sunIntensity: 2.15,
    fillColor: '#ffe4bc', fillIntensity: 0.30, hemiSky: '#cce6ff', hemiGround: '#b99d7a',
    hemiIntensity: 0.54, envIntensity: 0.72, sunbeamTint: '#fff2d8', sunbeamGain: 0.07, lampBoost: 1.0, exposure: 1,
  },
  sunset: {
    sunPosition: [-9.8, 4, -3.6], sunColor: '#ff9648', sunIntensity: 1.95,
    fillColor: '#ff8a7a', fillIntensity: 0.40, hemiSky: '#ffc299', hemiGround: '#754354',
    hemiIntensity: 0.42, envIntensity: 0.48, sunbeamTint: '#ffb266', sunbeamGain: 0.11, lampBoost: 1.35, exposure: 0.98,
  },
  night: {
    sunPosition: [-5.2, 9.5, -6.8], sunColor: '#76e8c8', sunIntensity: 0.52,
    fillColor: '#2c6b78', fillIntensity: 0.16, hemiSky: '#2d6864', hemiGround: '#162426',
    hemiIntensity: 0.24, envIntensity: 0.22, sunbeamTint: '#66f0cc', sunbeamGain: 0.025, lampBoost: 2.1, exposure: 0.94,
  },
} satisfies Record<TimeOfDay, {
  sunPosition: [number, number, number]
  sunColor: string
  sunIntensity: number
  fillColor: string
  fillIntensity: number
  hemiSky: string
  hemiGround: string
  hemiIntensity: number
  envIntensity: number
  sunbeamTint: string
  sunbeamGain: number
  lampBoost: number
  exposure: number
}>

export function canvasTexture(width: number, height: number, paint: (context: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  paint(canvas.getContext('2d')!)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

export function createArchEnvironment(renderer: THREE.WebGLRenderer) {
  const studio = new THREE.Scene()
  studio.background = new THREE.Color('#a5adb7')
  const dome = new THREE.SphereGeometry(16, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.64)
  const positions = dome.attributes.position
  const colors: number[] = []
  const horizon = new THREE.Color('#e9eff8').multiplyScalar(0.95)
  const zenith = new THREE.Color('#bfd8f3').multiplyScalar(1.44)
  const tint = new THREE.Color()
  for (let i = 0; i < positions.count; i++) {
    const height = THREE.MathUtils.smoothstep(positions.getY(i) / 16, -0.15, 0.95)
    tint.copy(horizon).lerp(zenith, height)
    colors.push(tint.r, tint.g, tint.b)
  }
  dome.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  studio.add(new THREE.Mesh(dome, new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true })))

  const lightCard = (
    color: string, intensity: number, width: number, height: number,
    position: THREE.Vector3, aim: THREE.Vector3,
  ) => {
    const material = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: intensity })
    const card = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material)
    card.position.copy(position)
    card.lookAt(aim)
    studio.add(card)
  }
  const origin = new THREE.Vector3()
  // Paired panes leave a visible mullion in low-roughness reflections.
  for (const z of [-1.8, 0.56]) {
    lightCard('#fff2d9', 5.0, 2.25, 3.3, new THREE.Vector3(-5.7, 3.1, z), new THREE.Vector3(0, 3.1, z))
  }
  for (const x of [-2.65, 0.03]) {
    lightCard('#fff7e7', 3.75, 2.54, 2.65, new THREE.Vector3(x, 2.75, -6.0), new THREE.Vector3(x, 2.75, 0))
  }
  lightCard('#c8e3ff', 1.35, 4.9, 3.5, new THREE.Vector3(6.0, 2.2, 2.15), origin)
  lightCard('#c89e6c', 0.72, 26, 26, new THREE.Vector3(0, -3.2, 0), origin)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const environment = pmrem.fromScene(studio, 0.015, 0.1, 30, { size: 256 })
  pmrem.dispose()
  disposeScene(studio)
  return environment
}

const amber = new THREE.Color('#ffb85c')
const neutral = new THREE.Color('#ffe5b9')
const daylight = new THREE.Color('#dbeaff')

export function kelvinToHex(k: number) {
  const color = k < 4000
    ? amber.clone().lerp(neutral, THREE.MathUtils.clamp((k - 2700) / 1300, 0, 1))
    : neutral.clone().lerp(daylight, THREE.MathUtils.clamp((k - 4000) / 2500, 0, 1))
  return color.getHex()
}

export function solid<T extends THREE.BufferGeometry, M extends THREE.Material>(
  parent: THREE.Object3D, geometry: T, material: M, x: number, y: number, z: number,
) {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.set(x, y, z)
  mesh.castShadow = mesh.receiveShadow = true
  parent.add(mesh)
  return mesh
}

export function box(
  parent: THREE.Object3D, material: THREE.Material,
  width: number, height: number, depth: number, x: number, y: number, z: number, radius = 0,
) {
  const geometry = radius > 0
    ? new RoundedBoxGeometry(width, height, depth, 2, radius)
    : new THREE.BoxGeometry(width, height, depth)
  return solid(parent, geometry, material, x, y, z)
}

const disposalCallbacks = new WeakMap<THREE.Object3D, () => void>()

export function onSceneDispose(object: THREE.Object3D, dispose: () => void) {
  disposalCallbacks.set(object, dispose)
}

export function disposeScene(root: THREE.Object3D, { shared, ownedMaterials = [] }: {
  shared?: ReadonlySet<THREE.Material>
  ownedMaterials?: THREE.Material[]
} = {}) {
  const owners: THREE.Object3D[] = []
  root.traverse((object) => { if (disposalCallbacks.has(object)) owners.push(object) })
  for (const object of owners) {
    const dispose = disposalCallbacks.get(object)!
    disposalCallbacks.delete(object)
    dispose()
  }
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const textures = new Set<THREE.Texture>()
  const skeletons = new Set<THREE.Skeleton>()
  const collectMaterial = (material: THREE.Material) => {
    if (shared?.has(material) || materials.has(material)) return
    materials.add(material)
    const values = Object.values(material)
    if (material instanceof THREE.ShaderMaterial) {
      for (const uniform of Object.values(material.uniforms)) values.push(uniform.value)
    }
    for (const value of values.flat()) {
      if (value instanceof THREE.Texture && !value.isRenderTargetTexture) textures.add(value)
    }
  }
  ownedMaterials.forEach(collectMaterial)
  root.traverse((object) => {
    if (object instanceof THREE.InstancedMesh) object.dispose()
    if (object instanceof THREE.SkinnedMesh) skeletons.add(object.skeleton)
    if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points) {
      geometries.add(object.geometry)
    } else if (!(object instanceof THREE.Sprite)) {
      return
    }
    if (Array.isArray(object.material)) object.material.forEach(collectMaterial)
    else collectMaterial(object.material)
  })
  geometries.forEach((geometry) => geometry.dispose())
  materials.forEach((material) => material.dispose())
  skeletons.forEach((skeleton) => skeleton.dispose())
  const bitmaps = new Set<ImageBitmap>()
  textures.forEach((texture) => {
    texture.dispose()
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) bitmaps.add(texture.image)
  })
  bitmaps.forEach((bitmap) => bitmap.close())
}
