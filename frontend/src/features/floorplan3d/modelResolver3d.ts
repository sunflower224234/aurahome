import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { DeviceProjection, DeviceType, PlacedFurniture } from '../../types/smarthome'
import type { FurnitureMaterials } from './furniture3d'
import type { SceneAssets } from './sceneHelpers'
import { box, disposeScene, kelvinToHex, onSceneDispose, solid } from './sceneHelpers'

type State = DeviceProjection['current_state']
type Animation = {
  height: number
  sync?: (state: State | undefined) => void
  tick?: (elapsed: number, dt: number) => boolean
  setLampBoost?: (boost: number) => void
}

const loader = new GLTFLoader()
type ModelLease = { promise: Promise<GLTF>; users: number }
const models = new Map<string, ModelLease>()

function disposeModel({ scenes }: GLTF) {
  const root = new THREE.Group()
  root.add(...scenes)
  disposeScene(root)
}

function leaseModel(url: string) {
  let lease = models.get(url)
  if (!lease) {
    lease = { promise: loader.loadAsync(url), users: 0 }
    models.set(url, lease)
  }
  lease.users++
  const { promise } = lease
  return {
    promise,
    release() {
      if (--lease.users !== 0) return
      // A React scene replacement may acquire the same URL during this commit.
      queueMicrotask(() => {
        if (lease.users !== 0 || models.get(url) !== lease) return
        models.delete(url)
        void promise.then(disposeModel, () => {})
      })
    },
  }
}

export function customModelUrl(type: DeviceType | undefined) {
  const url = type?.model_url?.trim()
  return url?.startsWith('/models/') || url?.startsWith('https://') ? url : undefined
}

function cylinder(group: THREE.Group, material: THREE.Material, top: number, bottom: number,
  height: number, x: number, y: number, z: number) {
  return solid(group, new THREE.CylinderGeometry(top, bottom, height, 24), material, x, y, z)
}

function cabinet(group: THREE.Group, w: number, d: number, m: FurnitureMaterials, chair: boolean): Animation {
  const leg = chair ? 0.28 : 0.17
  for (const x of [-w * 0.36, w * 0.36]) {
    for (const z of [-d * 0.32, d * 0.32]) {
      const foot = cylinder(group, m.oakEdge, 0.023, 0.013, leg, x, leg * 0.51, z)
      foot.rotation.set(Math.sign(z) * 0.10, 0, -Math.sign(x) * 0.13)
    }
  }
  if (chair) {
    box(group, m.oak, w * 0.82, 0.067, d * 0.80, 0, 0.30, 0, 0.025)
    box(group, m.linen, w * 0.72, 0.115, d * 0.70, 0, 0.37, d * 0.03, 0.049)
    box(group, m.oak, w * 0.79, 0.38, 0.052, 0, 0.54, -d * 0.37, 0.024).rotation.x = -0.13
    box(group, m.cream, w * 0.68, 0.32, 0.081, 0, 0.54, -d * 0.30, 0.035).rotation.x = -0.13
    for (const x of [-w * 0.42, w * 0.42]) {
      box(group, m.oak, 0.047, 0.21, 0.044, x, 0.42, d * 0.25, 0.014)
      box(group, m.oak, 0.064, 0.044, d * 0.83, x, 0.54, -d * 0.019, 0.018)
    }
    return { height: 0.74 }
  }
  const height = THREE.MathUtils.clamp(w * 0.55 + 0.36, 0.57, 0.94)
  const top = leg + height
  box(group, m.oakEdge, w * 0.94, height, d * 0.89, 0, leg + height / 2, 0, 0.026)
  box(group, m.oak, w * 0.98, 0.035, d * 0.94, 0, top, 0, 0.012)
  for (const x of [-w * 0.228, w * 0.228]) {
    box(group, m.oak, w * 0.448, height * 0.92, 0.023, x, leg + height / 2, d * 0.431, 0.009)
    box(group, m.grain, w * 0.377, height * 0.80, 0.012, x, leg + height / 2, d * 0.443, 0.006)
    box(group, m.brass, w * 0.082, 0.013, 0.025, x - Math.sign(x) * w * 0.126,
      leg + height * 0.68, d * 0.46, 0.005)
  }
  const vaseR = Math.min(d * 0.16, 0.058)
  const profile = [[0, 0], [0.75, 0], [1, 0.27], [0.93, 0.64], [0.46, 0.88], [0.43, 1],
    [0.31, 1], [0.31, 0.67], [0, 0.18]].map(([x, y]) => new THREE.Vector2(x * vaseR, y * 0.14))
  solid(group, new THREE.LatheGeometry(profile, 24), m.terracotta, w * 0.25, top + 0.018, -d * 0.12)
  for (const [i, cover] of [m.sage, m.petrol, m.sand].entries()) {
    const y = top + 0.027 + i * 0.022
    const width = Math.min(w * 0.35, 0.22) * (1 - i * 0.075)
    box(group, cover, width, 0.022, d * 0.52, -w * 0.21, y, i * 0.007, 0.004)
    box(group, m.sheets, width * 0.92, 0.014, d * 0.52, -w * 0.21, y, i * 0.007 + 0.004, 0.002)
  }
  return { height: top + 0.158 }
}

function softSprite(group: THREE.Group, alphaMap: THREE.Texture, color: string) {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    alphaMap, color, transparent: true, opacity: 0, depthWrite: false,
  }))
  sprite.raycast = () => {}
  sprite.visible = false
  group.add(sprite)
  return sprite
}

function lighting(body: THREE.Group, effects: THREE.Group, r: number, m: FurnitureMaterials, alpha: THREE.Texture): Animation {
  const globe = new THREE.MeshStandardMaterial({ color: '#fff3de', emissive: '#ffba76', emissiveIntensity: 0, roughness: 0.36 })
  const sourceY = r * 2.8
  cylinder(body, m.terracotta, r * 0.49, r * 0.98, r * 1.73, 0, r * 0.865, 0)
  cylinder(body, m.brass, r * 0.39, r * 0.46, r * 0.57, 0, r * 1.98, 0)
  solid(body, new THREE.SphereGeometry(r * 0.77, 24, 16), globe, 0, sourceY, 0)
  const light = new THREE.PointLight('#ffba76', 0, 4.3, 1.6)
  const halo = softSprite(effects, alpha, '#ffba76')
  halo.material.blending = THREE.AdditiveBlending
  effects.position.y = sourceY
  effects.add(light)
  let target = 0
  let level = 0
  let boost = 1
  const color = new THREE.Color('#ffba76')
  const wanted = color.clone()
  return {
    height: sourceY + r * 0.77,
    sync(state) {
      const brightness = typeof state?.brightness === 'number' ? state.brightness : 100
      target = state?.power === true ? brightness / 100 : 0
      wanted.setHex(kelvinToHex(typeof state?.color_temp === 'number' ? state.color_temp : 3000))
    },
    setLampBoost(value) { boost = value },
    tick(_elapsed, dt) {
      const mix = 1 - Math.exp(-9 * dt)
      level = Math.abs(target - level) < 0.001 ? target : THREE.MathUtils.lerp(level, target, mix)
      color.lerp(wanted, mix)
      globe.emissive.copy(color)
      globe.emissiveIntensity = level * boost * 1.35
      light.color.copy(color)
      light.intensity = level * boost * 5.6
      halo.visible = level > 0.001
      halo.material.color.copy(color)
      halo.material.opacity = level * boost * 0.18
      halo.scale.setScalar(r * (3.6 + level * 1.7))
      return false
    },
  }
}

function sensor(body: THREE.Group, effects: THREE.Group, r: number, m: FurnitureMaterials): Animation {
  cylinder(body, m.oak, r * 0.95, r, r * 0.26, 0, r * 0.13, 0)
  const ceramic = solid(body, new THREE.SphereGeometry(r * 0.82, 24, 14), m.white, 0, r * 0.63, 0)
  ceramic.scale.set(1, 0.62, 1)
  const led = new THREE.MeshStandardMaterial({ color: '#699989', emissive: '#79dbce' })
  const ring = solid(effects, new THREE.TorusGeometry(r * 0.74, r * 0.028, 6, 32), led, 0, 0, 0)
  ring.rotation.x = -Math.PI / 2
  ring.castShadow = false
  effects.position.y = r * 0.41
  return {
    height: r * 1.15,
    tick(elapsed) {
      led.emissiveIntensity = 0.53 + 0.23 * Math.sin(elapsed * 2.4)
      return false
    },
  }
}

function appliance(body: THREE.Group, effects: THREE.Group, r: number, m: FurnitureMaterials, alpha: THREE.Texture): Animation {
  const height = THREE.MathUtils.clamp(r * 2.7, 0.26, 0.84)
  const profile = [[0, 0.017], [0.76, 0.017], [0.94, 0.041], [1, 0.074], [1, height - 0.035],
    [0.96, height - 0.012], [0.85, height], [0, height]].map(([x, y]) => new THREE.Vector2(x * r, y))
  solid(body, new THREE.LatheGeometry(profile, 32), m.white, 0, 0, 0)
  cylinder(body, m.graphite, r * 0.72, r * 0.72, 0.012, 0, height, 0)
  for (let i = -3; i <= 3; i++) {
    const z = i * r * 0.19
    box(body, m.silver, 2 * Math.sqrt((r * 0.69) ** 2 - z ** 2), 0.007, r * 0.066, 0, height + 0.008, z, 0.002)
  }
  const led = new THREE.MeshStandardMaterial({ color: '#82a69c', emissive: '#79c8b8', emissiveIntensity: 0 })
  solid(body, new THREE.TorusGeometry(r * 0.979, 0.004, 6, 32), led, 0, height - 0.033, 0).rotation.x = -Math.PI / 2
  effects.position.y = height
  const mist = Array.from({ length: 3 }, () => softSprite(effects, alpha, '#e3efea'))
  let power = false
  let strength = 0
  return {
    height: height + 0.018,
    sync(state) { power = state?.power === true },
    tick(elapsed, dt) {
      strength = THREE.MathUtils.damp(strength, Number(power), 9, dt)
      led.emissiveIntensity = strength * 0.9
      mist.forEach((puff, i) => {
        const phase = (elapsed * 0.48 + i / mist.length) % 1
        puff.visible = power && strength > 0.01
        puff.position.set(Math.sin(phase * Math.PI * 2 + i) * r * 0.42, 0.05 + phase * 0.34, 0)
        puff.scale.set(r * (1 + phase * 1.8), 0.13 + phase * 0.12, 1)
        puff.material.opacity = strength * Math.sin(phase * Math.PI) * 0.25
      })
      return false
    },
  }
}

function prototypeCategory(category: string | undefined, name: string) {
  if (category === 'lighting' || category === 'sensor' || category === 'furniture') return category
  if (/sensor|传感/.test(name)) return 'sensor'
  if (/chair|stool|seating|cabinet|wardrobe|shelf|bookcase|椅|凳|柜|书架/.test(name)) return 'furniture'
  if (/lamp|light|灯/.test(name)) return 'lighting'
  return 'appliance'
}

export function buildCustomFurnitureMesh(root: THREE.Group, item: PlacedFurniture, deviceType: DeviceType | undefined,
  w: number, d: number, materials: FurnitureMaterials, halationAlpha: THREE.Texture, assets: SceneAssets): Animation {
  const fallbackGroup = new THREE.Group()
  const effects = new THREE.Group()
  root.add(fallbackGroup, effects)
  const name = `${item.type_code} ${item.name} ${deviceType?.display_name ?? ''}`.toLowerCase()
  const category = prototypeCategory(deviceType?.category, name)
  const radius = Math.min(w, d) * 0.46
  const chair = /chair|stool|seating|椅|凳/.test(name)
  const prototype = category === 'lighting'
    ? lighting(fallbackGroup, effects, radius, materials, halationAlpha)
    : category === 'sensor'
      ? sensor(fallbackGroup, effects, radius, materials)
      : category === 'furniture'
        ? cabinet(fallbackGroup, w, d, materials, chair)
        : appliance(fallbackGroup, effects, radius, materials, halationAlpha)
  const url = customModelUrl(deviceType)
  if (!url) return prototype

  const lease = leaseModel(url)
  let disposed = false
  let dirty = false
  let powered = true
  let imported: THREE.Group | undefined
  let mixer: THREE.AnimationMixer | undefined
  const animation: Animation = {
    height: prototype.height,
    setLampBoost: prototype.setLampBoost,
    sync(state) {
      powered = state?.power !== false
      prototype.sync?.(state)
    },
    tick(elapsed, dt) {
      prototype.tick?.(elapsed, dt)
      const moving = Boolean(mixer && powered && elapsed > 0)
      if (moving) mixer!.update(dt)
      const changed = dirty || moving
      dirty = false
      return changed
    },
  }
  onSceneDispose(root, () => {
    disposed = true
    if (imported) {
      mixer?.stopAllAction()
      mixer?.uncacheRoot(imported)
      imported.traverse((object) => {
        if (object instanceof THREE.SkinnedMesh) object.skeleton.dispose()
        if (object instanceof THREE.InstancedMesh) object.dispose()
      })
      imported.parent!.removeFromParent()
    }
    lease.release()
  })
  assets.load(lease.promise, ({ scene, animations }) => {
    if (disposed) return
    const bounds = new THREE.Box3().setFromObject(scene)
    if (bounds.isEmpty()) return
    const size = bounds.getSize(new THREE.Vector3())
    const scale = Math.min(w * 0.92 / size.x, d * 0.92 / size.z, 1.45 / size.y)
    if (!Number.isFinite(scale) || scale <= 0) return
    const center = bounds.getCenter(new THREE.Vector3())
    let skinned = false
    scene.traverse((object) => { if (object instanceof THREE.SkinnedMesh) skinned = true })
    const model = skinned ? cloneSkinned(scene) as THREE.Group : scene.clone(true)
    const normalized = new THREE.Group()
    normalized.scale.setScalar(scale)
    normalized.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale)
    normalized.add(model)
    model.traverse((object) => {
      if (object instanceof THREE.Mesh) object.castShadow = object.receiveShadow = true
    })
    if (animations.length > 0) {
      mixer = new THREE.AnimationMixer(model)
      mixer.clipAction(animations[0]).play()
    }
    animation.height = size.y * scale
    effects.position.y *= animation.height / prototype.height
    if (category === 'sensor') effects.scale.setScalar(Math.min(1, scale * Math.min(size.x, size.z) / (radius * 2)))
    root.add(normalized)
    imported = model
    fallbackGroup.removeFromParent()
    disposeScene(fallbackGroup, { shared: new Set(Object.values(materials)) })
    fallbackGroup.clear()
    dirty = true
  }, (error) => {
    if (!disposed) console.warn('模型加载失败，保留内置外观', item.type_code, error)
  })
  return animation
}
