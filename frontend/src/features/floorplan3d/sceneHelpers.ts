import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import type { FloorPlanSnapshot, Point } from '../../types/smarthome'
import type { Bounds } from '../floorplan/furnitureGeometry'

export { designWindows } from '../floorplan/furnitureGeometry'
export { roomFloorAssetKey } from '../floorplan/pbrAssets'

type PlanSize = Pick<FloorPlanSnapshot, 'width_cm' | 'height_cm'>
export type FloorTextureKey = 'floor_oak' | 'floor_carpet' | 'floor_tile'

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

export function floorGeometry(plan: PlanSize, polygon: Point[]) {
  const shape = new THREE.Shape(polygon.map(({ x_cm, y_cm }) =>
    new THREE.Vector2(x_cm / 100, -y_cm / 100),
  ))
  const geometry = new THREE.ShapeGeometry(shape)
  geometry.rotateX(-Math.PI / 2)
  geometry.translate(-plan.width_cm / 200, 0, -plan.height_cm / 200)
  return geometry
}

// Each texture is shared by the rooms of one renderer and disposed with that renderer.
export function createFloorTextureCache(onLoad: (key: FloorTextureKey, texture: THREE.Texture) => void) {
  const loader = new THREE.TextureLoader()
  const textures = new Map<FloorTextureKey, THREE.Texture>()
  return (key: FloorTextureKey) => {
    const cached = textures.get(key)
    if (cached) return cached
    let active = true
    const texture: THREE.Texture = loader.load(`/assets/${key}.png`, (loaded) => {
      if (!active) return
      loaded.colorSpace = THREE.SRGBColorSpace
      loaded.wrapS = loaded.wrapT = THREE.RepeatWrapping
      loaded.anisotropy = 8
      loaded.needsUpdate = true
      queueMicrotask(() => {
        if (active) onLoad(key, loaded)
      })
    })
    texture.addEventListener('dispose', () => { active = false })
    texture.colorSpace = THREE.SRGBColorSpace
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.anisotropy = 8
    textures.set(key, texture)
    return texture
  }
}

export const ARCH_SUN = new THREE.Vector3(-7.4, 8.2, -4.6)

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

export function disposeScene(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const textures = new Set<THREE.Texture>()
  root.traverse((object) => {
    if (object instanceof THREE.InstancedMesh) object.dispose()
    if (object instanceof THREE.Mesh || object instanceof THREE.Line) {
      geometries.add(object.geometry)
    } else if (!(object instanceof THREE.Sprite)) {
      return
    }
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material)
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture && !value.isRenderTargetTexture) textures.add(value)
      }
    }
  })
  geometries.forEach((geometry) => geometry.dispose())
  materials.forEach((material) => material.dispose())
  textures.forEach((texture) => texture.dispose())
}
