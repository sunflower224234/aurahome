import { useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import type { DeviceProjection, DeviceType, FloorPlanSnapshot, PlacedFurniture, RobotPlanResponse, RobotTrack, Role, Room, TimeOfDay } from '../../types/smarthome'
import { ENUM_LABELS, ROBOT_STATE_LABELS } from '../../utils/labels'
import { playDropSound, playToggleSound } from '../../utils/sound'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { boundsOverlap, furnitureBounds } from '../floorplan/furnitureGeometry'
import { buildArchitecture } from './architecture3d'
import type { OpeningHit } from './architecture3d'
import { createBlueprintSheet } from './blueprintCanvas3d'
import { buildFurniture } from './furniture3d'
import type { FurnitureHit, PropHit } from './furniture3d'
import { buildCleaningOverlay } from './cleaningOverlay3d'
import { attachOrigamiClayAndEdges, rangeProgress } from './origamiTransition3d'
import { createProceduralPbr } from './proceduralPbr'
import { TIME_OF_DAY_PRESETS, cmToWorld, coversPoint, createArchEnvironment, disposeScene, polygonBounds, roomAt, visibleBounds } from './sceneHelpers'

export type CameraPresetId = 'overview' | 'living' | 'bedroom' | 'study' | 'top'
export type CameraPreset = { id: CameraPresetId; room?: Room }
export type TransitionMode = 'none' | 'intro' | 'to-3d' | 'to-2d'
export type TransitionRequest = { id: number; mode: TransitionMode; durationSec: number }

type Props = {
  plan: FloorPlanSnapshot | null
  devices: Record<string, DeviceProjection>
  role: Role
  robotLocked: boolean
  robotTrack: RobotTrack | undefined
  robotPlan: RobotPlanResponse | null
  showOverlay: boolean
  selectedFurnitureId: number | null
  selectedDeviceId: string | null
  preset: CameraPreset
  presetRequest: number
  selectItem: (furnitureId: number | null, deviceId: string | null) => void
  toggleOpening: (openingId: string) => Promise<void>
  sendDeviceCommand: (deviceId: string, capability: string, value: boolean | number) => Promise<void>
  editing?: boolean
  types?: DeviceType[]
  timeOfDay?: TimeOfDay
  followRobot?: boolean
  active?: boolean
  transition?: TransitionRequest | null
  onTransitionComplete?: (mode: TransitionMode, requestId: number) => void
  onMoveFurniture?: (id: number, x_cm: number, y_cm: number, roomId?: number) => void
  onDropNewItem?: (typeCode: string, x_cm: number, y_cm: number, roomId: number) => void
  onEnterEdit?: () => void
  onRotateFurniture?: (id: number) => void
  onDeleteFurniture?: (id: number) => void
  onToggleRobot?: () => void
  onFollowRobotChange?: (following: boolean) => void
}

type Hit = OpeningHit | FurnitureHit | PropHit
type CameraDestination = { target: THREE.Vector3; orbit: THREE.Spherical }
type PointerPress = { id: number; x: number; y: number }
type FurnitureDrag = PointerPress & {
  item: PlacedFurniture
  offset: THREE.Vector3
  placement: { x: number; y: number; roomId: number }
  moved: boolean
}
const FURNITURE_MIME = 'application/x-aurahome-type'
const MIN_DISTANCE = 4.5
const MAX_DISTANCE = 18.5
const FIELD_OF_VIEW = 35

function canEdit(props: Props) {
  return props.editing === true && props.role === 'admin' && !props.robotLocked
}

function selectedItem(props: Props) {
  return props.plan?.furniture.find((item) => item.id === props.selectedFurnitureId
    || (item.deviceId !== null && item.deviceId === props.selectedDeviceId))
}

function monitorAction(props: Props, item: PlacedFurniture) {
  if (item.deviceId === null) return
  const deviceId = item.deviceId
  const device = props.devices[deviceId]
  if (!device || device.online_status === 'offline') return
  const type = props.types?.find(({ type_code }) => type_code === item.type_code)
  const lighting = type ? type.category === 'lighting' : item.type_code === 'lamp'
  if (props.role === 'guest' && !lighting) return
  const state = device.current_state
  if (item.type_code === 'robot') {
    if (!props.onToggleRobot) return
    const pose = props.robotTrack?.pose
    const active = pose?.robotId === deviceId && (pose.state === 'cleaning' || pose.state === 'returning')
    return { label: active ? '停止' : '启动清扫', run: props.onToggleRobot }
  }
  if (item.type_code === 'curtain' && typeof state.open_percent === 'number') {
    const open = state.open_percent > 0
    return { label: open ? '闭合' : '拉开', run: () => void props.sendDeviceCommand(deviceId, 'open_percent', open ? 0 : 100) }
  }
  const writable = type ? type.capabilities.some((cap) => cap.cap_key === 'power' && cap.writable && cap.data_type === 'boolean')
    : item.type_code === 'lamp' || item.type_code === 'ac'
  if (!writable || typeof state.power !== 'boolean') return
  const value = !state.power
  return {
    label: lighting ? (value ? '开灯' : '关灯') : (value ? '开启' : '关闭'),
    run: () => void props.sendDeviceCommand(deviceId, 'power', value),
  }
}

function snapCoordinate(position: number, grid: number, halfSize: number, length: number) {
  return THREE.MathUtils.clamp(Math.round(position / grid) * grid, halfSize, length - halfSize)
}

function nearestRoomGridPoint(room: Room, plan: FloorPlanSnapshot, x: number, y: number, halfW: number, halfH: number) {
  const bounds = polygonBounds(room.polygon)
  const step = plan.edit_grid_cm || 20
  const startX = Math.ceil(Math.max(bounds.left, halfW) / step) * step
  const startY = Math.ceil(Math.max(bounds.top, halfH) / step) * step
  const endX = Math.min(bounds.right, plan.width_cm - halfW)
  const endY = Math.min(bounds.bottom, plan.height_cm - halfH)
  let nearest: FurnitureDrag['placement'] | undefined
  let distance = Infinity
  for (let row = startY; row <= endY; row += step) {
    const vertical = (row - y) ** 2
    if (vertical >= distance) continue
    for (let column = startX; column <= endX; column += step) {
      const score = (column - x) ** 2 + vertical
      if (score >= distance || !coversPoint(room.polygon, column, row)) continue
      nearest = { x: column, y: row, roomId: room.id }
      distance = score
    }
  }
  return nearest
}

function overheadPlanDestination(
  plan: FloorPlanSnapshot,
  guest: boolean,
  camera: THREE.PerspectiveCamera,
  clientWidth: number,
  clientHeight: number,
): CameraDestination {
  const bounds = visibleBounds(plan, guest)
  const target = cmToWorld(plan, (bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2, 0)
  const widthCm = Math.max(100, bounds.right - bounds.left)
  const heightCm = Math.max(100, bounds.bottom - bounds.top)
  const fit = Math.max(0.06, Math.min((clientWidth - 148) / widthCm, (clientHeight - 136) / heightCm))
  const visibleHeightM = clientHeight / (fit * 100)
  const radius = Math.max(
    MIN_DISTANCE,
    visibleHeightM / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) - 0.008,
  )
  return { target, orbit: new THREE.Spherical(radius, 0.0005, 0) }
}

function cameraDestination(plan: FloorPlanSnapshot, guest: boolean, preset: CameraPreset, camera: THREE.PerspectiveCamera): CameraDestination {
  const bounds = preset.room ? polygonBounds(preset.room.polygon) : visibleBounds(plan, guest)
  const target = cmToWorld(plan, (bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2, preset.room ? 0.34 : 0.40)
  const top = preset.id === 'top'
  const orbit = new THREE.Spherical(1, top ? 0.12 : preset.room ? 0.68 : 0.67,
    top ? 0 : preset.id === 'bedroom' ? 0.52 : 0.21)
  const outward = new THREE.Vector3().setFromSpherical(orbit)
  const right = new THREE.Vector3(0, 1, 0).cross(outward).normalize()
  const up = new THREE.Vector3().crossVectors(outward, right)
  const heightTangent = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
  const widthTangent = heightTangent * camera.aspect
  const margin = preset.room ? 0.90 : 0.95
  const corner = new THREE.Vector3()
  let distance = MIN_DISTANCE
  for (const x of [bounds.left - 19, bounds.right + 19]) {
    for (const z of [bounds.top - 19, bounds.bottom + 19]) {
      for (const y of [-0.25, top ? 0.8 : 1.58]) {
        corner.set((x - plan.width_cm / 2) / 100, y, (z - plan.height_cm / 2) / 100).sub(target)
        const fit = Math.max(Math.abs(corner.dot(right)) / widthTangent, Math.abs(corner.dot(up)) / heightTangent)
        distance = Math.max(distance, corner.dot(outward) + fit / margin)
      }
    }
  }
  orbit.radius = Math.min(distance, MAX_DISTANCE)
  return { target, orbit }
}

function tooltipText(hit: Hit, props: Props) {
  if (hit.kind === 'opening') {
    const isOpen = props.plan!.openings.find(({ id }) => id === hit.openingId)!.is_open
    if (props.role === 'admin') return props.robotLocked ? '清扫锁定 · 门洞' : '点击开关门'
    return isOpen ? '门已打开' : '门已关闭'
  }
  if (hit.kind === 'prop') return hit.name
  const device = hit.deviceId === null ? undefined : props.devices[hit.deviceId]
  if (!device) return hit.name
  if (device.online_status === 'offline') return hit.name + ' · 离线'
  const state = device.current_state
  let status: string | undefined
  if (hit.kind === 'robot') {
    const pose = props.robotTrack?.pose
    const robotState = pose?.robotId === hit.deviceId ? pose.state : 'standby'
    status = ROBOT_STATE_LABELS[robotState]
  } else if (hit.typeCode === 'curtain') {
    status = '开启 ' + state.open_percent + '%'
  } else if (typeof state.power === 'boolean') {
    status = !state.power ? '已关闭'
      : hit.typeCode === 'ac' ? (ENUM_LABELS[String(state.mode)] ?? String(state.mode)) + ' ' + state.target_temp + '°C'
      : hit.typeCode === 'lamp' ? '亮度 ' + state.brightness + '%' : '运行中'
  }
  return status ? hit.name + ' · ' + status : hit.name
}

function hitFrom(object: THREE.Object3D) {
  let hit: Hit | null = null
  for (let item: THREE.Object3D | null = object; item; item = item.parent) {
    if (!item.visible) return { visible: false, hit: null }
    if (item.userData.kind) hit = item.userData as Hit
  }
  return { visible: true, hit }
}

function createPostProcessing(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
  const depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType)
  const beauty = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthTexture, samples: 4,
  })
  const composer = new EffectComposer(renderer, beauty)
  // RenderPass writes to the read buffer. GTAO and OutputPass each swap once.
  composer.swapBuffers()
  composer.writeBuffer.samples = 0
  composer.writeBuffer.depthBuffer = false
  composer.writeBuffer.depthTexture!.dispose()
  composer.writeBuffer.depthTexture = null
  const renderPass = new RenderPass(scene, camera, null, new THREE.Color(0x000000), 0)
  const gtaoPass = new GTAOPass(scene, camera, 1, 1, { depthTexture })
  gtaoPass.output = GTAOPass.OUTPUT.Default
  gtaoPass.blendIntensity = 0.68
  gtaoPass.updateGtaoMaterial({ radius: 0.34, distanceExponent: 1.4, thickness: 0.85, scale: 1.15, samples: 16, distanceFallOff: 1.0 })
  gtaoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, radiusExponent: 1, rings: 2, samples: 16 })
  // Keep the beauty pass's alpha, including transparent background and soft shadows.
  gtaoPass.blendMaterial.blendSrcAlpha = THREE.ZeroFactor
  gtaoPass.blendMaterial.blendDstAlpha = THREE.OneFactor

  const outputPass = new OutputPass()
  const fragment = outputPass.material.fragmentShader.replace(
    'gl_FragColor = texture2D( tDiffuse, vUv );',
    `gl_FragColor = texture2D( tDiffuse, vUv );
      float coverage = clamp( gl_FragColor.a, 0.0, 1.0 );
      gl_FragColor.rgb = coverage > 0.0 ? gl_FragColor.rgb / coverage : vec3( 0.0 );`,
  )
  const end = fragment.lastIndexOf('}')
  // Tone map straight RGB, then restore premultiplied alpha for browser compositing.
  outputPass.material.fragmentShader = fragment.slice(0, end)
    + 'gl_FragColor = vec4( gl_FragColor.rgb * coverage, coverage );\n}'
  composer.addPass(renderPass)
  composer.addPass(gtaoPass)
  composer.addPass(outputPass)
  return {
    composer,
    gtaoPass,
    dispose() {
      gtaoPass.dispose()
      gtaoPass.gtaoMaterial.dispose()
      gtaoPass.blendMaterial.dispose()
      outputPass.dispose()
      renderPass.dispose()
      composer.dispose()
    },
  }
}

function createScene(host: HTMLDivElement, tooltip: HTMLDivElement, popover: HTMLDivElement, current: () => Props) {
  const props = current()
  const plan = props.plan!
  const guest = props.role === 'guest'
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'high-performance' })
  if (!context) return null
  const renderer = new THREE.WebGLRenderer({
    canvas, context, antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'high-performance',
  })
  renderer.setClearColor(0x000000, 0)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  canvas.setAttribute('aria-label', '户型 3D 沙盘')
  canvas.setAttribute('role', 'img')
  host.prepend(canvas)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 0.08, 70)
  const radiance = createArchEnvironment(renderer)
  scene.environment = radiance.texture
  let timeOfDay = props.timeOfDay ?? 'afternoon'
  const initialMood = TIME_OF_DAY_PRESETS[timeOfDay]
  scene.environmentIntensity = initialMood.envIntensity

  const pbr = createProceduralPbr()
  const architecture = buildArchitecture(plan, guest, pbr)
  const furniture = buildFurniture(plan, pbr, props.types)
  const overlay = buildCleaningOverlay(plan)
  const blueprint = createBlueprintSheet(plan, guest, timeOfDay, renderer.capabilities.getMaxAnisotropy())
  const origami = attachOrigamiClayAndEdges([architecture.group, furniture.group], plan, guest, timeOfDay)
  scene.add(blueprint.mesh, architecture.group, furniture.group, overlay.group)
  // Three uses the scene IBL gain for implicit maps. Give the glossy finishes
  // an explicit map so their individual gains can be applied as well.
  const reflectiveMaterials = new Map<THREE.MeshPhysicalMaterial, number>()
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || !(object.material instanceof THREE.MeshPhysicalMaterial)) return
    const material = object.material
    if (material.envMapIntensity === 1 || material.envMap) return
    reflectiveMaterials.set(material, material.envMapIntensity)
    material.envMap = radiance.texture
    material.envMapIntensity *= scene.environmentIntensity
  })
  const { center, width, depth } = architecture
  const key = new THREE.DirectionalLight(initialMood.sunColor, initialMood.sunIntensity)
  const sun = new THREE.Vector3(...initialMood.sunPosition)
  key.castShadow = true
  key.position.copy(center).add(sun)
  key.target.position.copy(center)
  key.shadow.mapSize.set(2048, 2048)
  key.shadow.bias = -0.00025
  key.shadow.normalBias = 0.018
  key.shadow.radius = 2.6
  const shadowBounds = Math.hypot(width, depth) * 0.5 + 1.7
  Object.assign(key.shadow.camera, {
    left: -shadowBounds, right: shadowBounds, top: shadowBounds, bottom: -shadowBounds, near: 0.5, far: 36,
  })
  key.shadow.camera.updateProjectionMatrix()
  const fill = new THREE.DirectionalLight(initialMood.fillColor, initialMood.fillIntensity)
  fill.position.copy(center).add(new THREE.Vector3(5.5, 4.5, 5.5))
  fill.target.position.copy(center)
  const hemi = new THREE.HemisphereLight(initialMood.hemiSky, initialMood.hemiGround, initialMood.hemiIntensity)
  scene.add(hemi, key, key.target, fill, fill.target)
  const post = createPostProcessing(renderer, scene, camera)
  const { composer, gtaoPass } = post

  camera.position.set(0, 10, 6)
  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.dampingFactor = 0.07
  controls.minPolarAngle = 0.12
  controls.maxPolarAngle = Math.PI * 0.43
  controls.minDistance = 3.1
  controls.maxDistance = MAX_DISTANCE

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let sunbeamGain = initialMood.sunbeamGain
  let lampBoost = initialMood.lampBoost
  const beamTint = new THREE.Color(initialMood.sunbeamTint)
  renderer.toneMappingExposure = initialMood.exposure
  architecture.setSunMood(beamTint, sunbeamGain, sun)
  furniture.setLampBoost(lampBoost)
  const targetPosition = sun.clone()
  const targetColors = [key.color, fill.color, hemi.color, hemi.groundColor, beamTint].map((color) => color.clone())
  let remainingMood = 0
  const updateMood = (dt: number, requested: TimeOfDay) => {
    const target = TIME_OF_DAY_PRESETS[requested]
    if (requested !== timeOfDay) {
      timeOfDay = requested
      blueprint.updateTheme(requested, current().plan ?? plan, guest)
      origami.setTheme(requested)
      remainingMood = 1
      targetPosition.set(...target.sunPosition)
      targetColors[0].set(target.sunColor)
      targetColors[1].set(target.fillColor)
      targetColors[2].set(target.hemiSky)
      targetColors[3].set(target.hemiGround)
      targetColors[4].set(target.sunbeamTint)
    }
    if (remainingMood === 0) return false
    const blend = reduceMotion.matches || remainingMood < 0.001 ? 1 : 1 - Math.exp(-3.5 * dt)
    remainingMood *= 1 - blend
    const { lerp } = THREE.MathUtils
    const moving = !sun.equals(targetPosition)
    sun.lerp(targetPosition, blend)
    key.position.copy(center).add(sun)
    key.color.lerp(targetColors[0], blend)
    key.intensity = lerp(key.intensity, target.sunIntensity, blend)
    fill.color.lerp(targetColors[1], blend)
    fill.intensity = lerp(fill.intensity, target.fillIntensity, blend)
    hemi.color.lerp(targetColors[2], blend)
    hemi.groundColor.lerp(targetColors[3], blend)
    hemi.intensity = lerp(hemi.intensity, target.hemiIntensity, blend)
    scene.environmentIntensity = lerp(scene.environmentIntensity, target.envIntensity, blend)
    for (const [material, gain] of reflectiveMaterials) material.envMapIntensity = gain * scene.environmentIntensity
    beamTint.lerp(targetColors[4], blend)
    sunbeamGain = lerp(sunbeamGain, target.sunbeamGain, blend)
    lampBoost = lerp(lampBoost, target.lampBoost, blend)
    renderer.toneMappingExposure = lerp(renderer.toneMappingExposure, target.exposure, blend)
    architecture.setSunMood(beamTint, sunbeamGain, sun)
    furniture.setLampBoost(lampBoost)
    return moving
  }
  let destination: CameraDestination | null = null
  let framingPreset: CameraPreset | null = props.preset
  const orbit = new THREE.Spherical()
  const offset = new THREE.Vector3()
  const transTarget = new THREE.Vector3()
  const transOrbit = new THREE.Spherical()

  type ActiveTransition = {
    id: number
    mode: Exclude<TransitionMode, 'none'>
    durationSec: number
    elapsed: number
    fromDest: CameraDestination
    toDest: CameraDestination
  }
  let activeTransition: ActiveTransition | null = null
  let lastTransitionId = 0
  let debugHold: { u: number; mode: Exclude<TransitionMode, 'none'> } | null = null
  let settledIn2D = false
  let elapsed = 0

  function applyTransitionVisuals(u: number, mode: Exclude<TransitionMode, 'none'>, time: number, fromDest: CameraDestination, toDest: CameraDestination) {
    const clamped = THREE.MathUtils.clamp(u, 0, 1)
    const bpDraw = mode === 'intro' ? rangeProgress(clamped, 0.0, 0.24) : 1.0
    const bpOpacity = 1.0 - THREE.MathUtils.smoothstep(clamped, 0.62, 0.86)
    blueprint.setState(bpDraw, bpOpacity, time, renderer.toneMappingExposure)

    const outerU = mode === 'intro' ? rangeProgress(clamped, 0.24, 0.56) : rangeProgress(clamped, 0.04, 0.48)
    const innerU = mode === 'intro' ? rangeProgress(clamped, 0.32, 0.60) : rangeProgress(clamped, 0.10, 0.52)
    const floorU = mode === 'intro' ? rangeProgress(clamped, 0.30, 0.64) : rangeProgress(clamped, 0.08, 0.56)
    const furnU = mode === 'intro' ? rangeProgress(clamped, 0.44, 0.72) : rangeProgress(clamped, 0.24, 0.66)
    architecture.setFold(outerU, innerU, floorU)
    furniture.setFold(furnU)

    const paperWeight = 1.0 - THREE.MathUtils.smoothstep(clamped, 0.84, 0.96)
    const waveProgress = mode === 'intro' ? rangeProgress(clamped, 0.56, 0.93) : rangeProgress(clamped, 0.48, 0.92)
    const wavePos = THREE.MathUtils.lerp(-0.16, 1.28, waveProgress)
    const creaseStart = mode === 'intro' ? 0.22 : 0.04
    const creaseOpacity = 0.82 * THREE.MathUtils.smoothstep(clamped, creaseStart, creaseStart + 0.14) * (1.0 - THREE.MathUtils.smoothstep(clamped, 0.86, 0.96))
    origami.setState(paperWeight, wavePos, creaseOpacity)

    // Keep gtaoPass.enabled = true ALWAYS to preserve EffectComposer's even swap parity (beauty stays in readBuffer)
    gtaoPass.blendIntensity = 0.68 * THREE.MathUtils.smoothstep(clamped, 0.34, 0.56)
    overlay.group.visible = clamped > 0.78

    // Smooth cinema crane interpolation between zenith overhead blueprint and target 3D framing.
    // Call camera.lookAt directly instead of controls.update() so OrbitControls never clamps phi >= 0.12 or radius <= MAX_DISTANCE!
    const camStart = mode === 'intro' ? 0.18 : 0.0
    const camT = THREE.MathUtils.smoothstep(clamped, camStart, 1.0)
    const easedCam = camT * camT * (3 - 2 * camT)
    const startCam = mode === 'to-2d' ? toDest : fromDest
    const endCam = mode === 'to-2d' ? fromDest : toDest
    // When mode === 'to-2d', clamped runs 1 -> 0, so startCam=overhead (u=0) and endCam=3D (u=1)
    transTarget.lerpVectors(startCam.target, endCam.target, easedCam)
    const thetaDiff = Math.atan2(
      Math.sin(endCam.orbit.theta - startCam.orbit.theta),
      Math.cos(endCam.orbit.theta - startCam.orbit.theta),
    )
    const arcLift = Math.sin(easedCam * Math.PI) * 0.12
    transOrbit.set(
      THREE.MathUtils.lerp(startCam.orbit.radius, endCam.orbit.radius, easedCam) + arcLift * 1.4,
      THREE.MathUtils.lerp(startCam.orbit.phi, endCam.orbit.phi, easedCam),
      startCam.orbit.theta + thetaDiff * easedCam,
    )
    controls.target.copy(transTarget)
    camera.position.copy(transTarget).add(offset.setFromSpherical(transOrbit))
    camera.lookAt(transTarget)
  }

  function settle3D() {
    settledIn2D = false
    blueprint.setState(1, 0, elapsed, renderer.toneMappingExposure)
    architecture.setFold(1, 1, 1)
    furniture.setFold(1)
    origami.setState(0, 1.5, 0)
    gtaoPass.blendIntensity = 0.68
    overlay.group.visible = true
    controls.enabled = true
  }

  function finishTransition(cancelled = false) {
    if (!activeTransition) return
    const finished = activeTransition
    activeTransition = null
    if (finished.mode === 'to-2d') {
      settledIn2D = true
      applyTransitionVisuals(0, 'to-2d', elapsed, finished.fromDest, finished.toDest)
      controls.enabled = false
      popover.hidden = true
      if (fitted) composer.render()
    } else {
      settle3D()
      controls.target.copy(finished.toDest.target)
      camera.position.copy(finished.toDest.target).add(offset.setFromSpherical(finished.toDest.orbit))
      controls.update()
      architecture.updateCutaway(camera.position, controls.target, 2, false)
      renderer.shadowMap.needsUpdate = true
    }
    if (!cancelled) current().onTransitionComplete?.(finished.mode, finished.id)
    else current().onTransitionComplete?.(finished.mode, finished.id)
  }

  function startTransition(request: TransitionRequest) {
    if (request.mode === 'none' || request.id === lastTransitionId) return
    if (debugHold && request.id === 1) {
      lastTransitionId = request.id
      return
    }
    settledIn2D = false
    lastTransitionId = request.id
    debugHold = null
    const state = current()
    const activePlan = state.plan ?? plan
    blueprint.updateTheme(state.timeOfDay ?? timeOfDay, activePlan, guest)
    origami.setTheme(state.timeOfDay ?? timeOfDay)

    const { clientWidth, clientHeight } = host
    const overDest = overheadPlanDestination(activePlan, guest, camera, Math.max(320, clientWidth), Math.max(240, clientHeight))
    const presetDest = cameraDestination(activePlan, guest, state.preset, camera)

    if (reduceMotion.matches || request.durationSec <= 0.05) {
      if (request.mode === 'to-2d') {
        applyTransitionVisuals(0, 'to-2d', elapsed, presetDest, overDest)
      } else {
        settle3D()
        controls.target.copy(presetDest.target)
        camera.position.copy(presetDest.target).add(offset.setFromSpherical(presetDest.orbit))
        controls.update()
        architecture.updateCutaway(camera.position, controls.target, 2, false)
      }
      renderer.shadowMap.needsUpdate = true
      state.onTransitionComplete?.(request.mode, request.id)
      return
    }

    destination = null
    clearDrag()
    setHover(null)
    popover.hidden = true
    controls.enabled = false

    let fromDest: CameraDestination
    let toDest: CameraDestination
    if (request.mode === 'to-2d') {
      const curOrbit = new THREE.Spherical().setFromVector3(offset.subVectors(camera.position, controls.target))
      fromDest = { target: controls.target.clone(), orbit: curOrbit }
      toDest = overDest
    } else {
      fromDest = overDest
      toDest = presetDest
    }

    activeTransition = {
      id: request.id,
      mode: request.mode,
      durationSec: request.durationSec,
      elapsed: 0,
      fromDest,
      toDest,
    }
    applyTransitionVisuals(request.mode === 'to-2d' ? 1 : 0, request.mode, elapsed, fromDest, toDest)
    architecture.updateCutaway(camera.position, controls.target, 2, request.mode !== 'to-2d')
    renderer.shadowMap.needsUpdate = true
    if (fitted) composer.render()
  }

  const updateCamera = (dt: number) => {
    if (!destination) return
    const { target, orbit: goal } = destination
    orbit.setFromVector3(offset.subVectors(camera.position, controls.target))
    const theta = Math.atan2(Math.sin(goal.theta - orbit.theta), Math.cos(goal.theta - orbit.theta))
    const close = controls.target.distanceToSquared(target) < 0.00001
      && Math.abs(goal.phi - orbit.phi) + Math.abs(theta) + Math.abs(goal.radius - orbit.radius) < 0.004
    if (reduceMotion.matches || close) {
      controls.target.copy(target)
      camera.position.copy(target).add(offset.setFromSpherical(goal))
      destination = null
    } else {
      const blend = 1 - Math.exp(-5.9 * dt)
      controls.target.lerp(target, blend)
      orbit.set(THREE.MathUtils.lerp(orbit.radius, goal.radius, blend), THREE.MathUtils.lerp(orbit.phi, goal.phi, blend),
        orbit.theta + theta * blend)
      camera.position.copy(controls.target).add(offset.setFromSpherical(orbit))
    }
  }
  let fitted = false
  const renderSize = new THREE.Vector2()
  const fitCanvas = () => {
    const { clientWidth, clientHeight } = host
    if (clientWidth === 0 || clientHeight === 0) return
    const density = Math.min(window.devicePixelRatio, 1.5, Math.sqrt(1_200_000 / (clientWidth * clientHeight)))
    const densityChanged = renderer.getPixelRatio() !== density
    renderer.getSize(renderSize)
    if (fitted && !densityChanged && renderSize.x === clientWidth && renderSize.y === clientHeight) return
    const aspect = clientWidth / clientHeight
    camera.aspect = aspect
    camera.fov = FIELD_OF_VIEW + THREE.MathUtils.clamp((1.2 - aspect) * 18, 0, 18)
    camera.updateProjectionMatrix()
    if (densityChanged) {
      renderer.setPixelRatio(density)
      composer.setPixelRatio(density)
    }
    renderer.setSize(clientWidth, clientHeight, false)
    composer.setSize(clientWidth, clientHeight)
    if (framingPreset) {
      const fit = cameraDestination(plan, guest, framingPreset, camera)
      if (fitted) {
        destination = fit
      } else {
        controls.target.copy(fit.target)
        camera.position.copy(fit.target).add(offset.setFromSpherical(fit.orbit))
        controls.update()
      }
    }
    if (!fitted) {
      fitted = true
      const params = new URLSearchParams(window.location.search)
      const introUParam = params.get('introU')
      const introU = introUParam !== null ? Number(introUParam) : NaN
      if (Number.isFinite(introU) && introU >= 0 && introU <= 1) {
        const rawMode = params.get('introMode')
        const holdMode: Exclude<TransitionMode, 'none'> = rawMode === 'to-2d' || rawMode === 'to-3d' ? rawMode : 'intro'
        const state = current()
        const activePlan = state.plan ?? plan
        blueprint.updateTheme(state.timeOfDay ?? timeOfDay, activePlan, guest)
        origami.setTheme(state.timeOfDay ?? timeOfDay)
        debugHold = { u: introU, mode: holdMode }
        controls.enabled = false
        const overDest = overheadPlanDestination(activePlan, guest, camera, Math.max(320, host.clientWidth), Math.max(240, host.clientHeight))
        const presetDest = cameraDestination(activePlan, guest, state.preset, camera)
        const fromDest = holdMode === 'to-2d' ? presetDest : overDest
        const toDest = holdMode === 'to-2d' ? overDest : presetDest
        applyTransitionVisuals(introU, holdMode, 0.5, fromDest, toDest)
        architecture.updateCutaway(camera.position, controls.target, 2, introU < 0.74)
        furniture.animateEffects(0, 2, architecture.wallHeights)
        renderer.shadowMap.needsUpdate = true
      } else {
        const initialTrans = current().transition
        if (initialTrans && initialTrans.mode !== 'none' && initialTrans.id !== lastTransitionId) {
          startTransition(initialTrans)
        } else {
          settle3D()
          architecture.updateCutaway(camera.position, controls.target, 2)
          furniture.animateEffects(0, 2, architecture.wallHeights)
          renderer.shadowMap.needsUpdate = true
        }
      }
    }
    composer.render()
  }

  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  const floorPoint = new THREE.Vector3()
  const projected = new THREE.Vector3()
  const pickable = [architecture.group, furniture.group]
  const furniturePickable = [furniture.group]
  let hovered: Hit | null = null
  let pointer: { x: number; y: number } | null = null
  let press: (PointerPress & { dragged: boolean }) | null = null
  let lastClick = false
  let lastHoverCheck = -Infinity
  let pointerMoved = false
  let pendingDoor = false
  let drag: FurnitureDrag | null = null
  const followDestination: CameraDestination = { target: new THREE.Vector3(), orbit: new THREE.Spherical(4.9, 0.62, 0.22) }
  let following = false
  let followInterrupted = false

  function aimRay(x: number, y: number) {
    const rect = canvas.getBoundingClientRect()
    ndc.set((x - rect.left) / rect.width * 2 - 1, 1 - (y - rect.top) / rect.height * 2)
    raycaster.setFromCamera(ndc, camera)
  }

  function pick(x: number, y: number) {
    aimRay(x, y)
    for (const { object } of raycaster.intersectObjects(pickable, true)) {
      const result = hitFrom(object)
      if (result.visible) return result.hit
    }
    return null
  }

  function pickFurniture(x: number, y: number) {
    aimRay(x, y)
    for (const { object } of raycaster.intersectObjects(furniturePickable, true)) {
      const { visible, hit } = hitFrom(object)
      if (visible && hit?.kind === 'furniture') return hit
    }
    return null
  }

  function dropPosition(clientX: number, clientY: number) {
    if (!fitted) return
    aimRay(clientX, clientY)
    if (!raycaster.ray.intersectPlane(floor, floorPoint)) return
    const plan = current().plan!
    const step = plan.edit_grid_cm || 20
    const x = snapCoordinate(floorPoint.x * 100 + plan.width_cm / 2, step, 0, plan.width_cm)
    const y = snapCoordinate(floorPoint.z * 100 + plan.height_cm / 2, step, 0, plan.height_cm)
    const room = roomAt(plan.rooms, x, y)
    if (room) return { x, y, roomId: room.id }
  }

  function setHover(next: Hit | null) {
    if (hovered === next) return
    hovered = next
    furniture.setHovered(next?.kind === 'furniture' || next?.kind === 'robot' ? next : null)
    architecture.setHovered(next?.kind === 'opening' ? next.openingId : null)
    tooltip.hidden = next === null
  }

  function renderTooltip() {
    if (!hovered || !pointer || press) return
    const state = current()
    const text = tooltipText(hovered, state)
    if (tooltip.textContent !== text) tooltip.textContent = text
    const rect = host.getBoundingClientRect()
    const x = THREE.MathUtils.clamp(pointer.x - rect.left + 13, 8, Math.max(8, rect.width - tooltip.offsetWidth - 8))
    const y = THREE.MathUtils.clamp(pointer.y - rect.top - tooltip.offsetHeight - 12, 6, rect.height - tooltip.offsetHeight - 6)
    tooltip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
    const grabbable = hovered.kind === 'furniture' && canEdit(state)
      || hovered.kind === 'opening' && (state.role !== 'admin' || state.robotLocked)
    canvas.style.cursor = grabbable ? 'grab' : 'pointer'
  }

  const stopPreset = () => {
    destination = null
    framingPreset = null
    if (current().followRobot && !followInterrupted) {
      followInterrupted = true
      current().onFollowRobotChange?.(false)
    }
  }
  function updateFollow(enabled: boolean) {
    if (!enabled) followInterrupted = false
    const robot = enabled && !followInterrupted ? furniture.getRobotWorldPosition() : null
    if (robot?.active) {
      following = true
      framingPreset = null
      followDestination.target.copy(robot.position)
      followDestination.target.y = 0.22
      followDestination.orbit.theta = 0.22 + Math.sin(robot.yaw) * 0.22
      destination = followDestination
    } else if (following) {
      following = false
      if (destination === followDestination) destination = null
    }
  }

  function updateDrag(event: PointerEvent, active: FurnitureDrag) {
    aimRay(event.clientX, event.clientY)
    if (!raycaster.ray.intersectPlane(floor, floorPoint)) return
    const plan = current().plan!
    const step = plan.edit_grid_cm || 20
    const bounds = furnitureBounds(active.item)
    const rawX = (floorPoint.x + active.offset.x) * 100 + plan.width_cm / 2
    const rawY = (floorPoint.z + active.offset.z) * 100 + plan.height_cm / 2
    const halfW = (bounds.right - bounds.left) / 2
    const halfH = (bounds.bottom - bounds.top) / 2
    const x = snapCoordinate(rawX, step, halfW, plan.width_cm)
    const y = snapCoordinate(rawY, step, halfH, plan.height_cm)
    const room = roomAt(plan.rooms, x, y)!
    const target = coversPoint(room.polygon, x, y) ? { x, y, roomId: room.id }
      : nearestRoomGridPoint(room, plan, x, y, halfW, halfH)
    if (target) active.placement = target
    const { x: placedX, y: placedY } = active.placement
    const footprint = furnitureBounds({ ...active.item, x_cm: placedX, y_cm: placedY })
    const collides = plan.furniture.some((item) => item.id !== active.item.id && boundsOverlap(footprint, furnitureBounds(item)))
    furniture.setDragState(active.item.id, placedX, placedY, !collides)
  }

  function clearDrag() {
    if (!drag) return
    drag = null
    window.removeEventListener('pointermove', onWindowDragMove, true)
    window.removeEventListener('pointerup', onWindowDragUp, true)
    window.removeEventListener('pointercancel', onWindowDragCancel, true)
    controls.enabled = true
    canvas.style.cursor = ''
    pointerMoved = true
    furniture.setDragState(null, 0, 0, false)
  }

  function onWindowDragMove(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 2) return
    drag.moved = true
    updateDrag(event, drag)
  }

  function onWindowDragUp(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return
    const state = current()
    const active = drag
    const dropped = canEdit(state) && (active.moved || Math.hypot(event.clientX - active.x, event.clientY - active.y) >= 2)
    if (dropped) updateDrag(event, active)
    clearDrag()
    if (!dropped) return
    const { item, placement: { x, y, roomId } } = active
    state.onMoveFurniture?.(item.id, x, y, roomId)
    furniture.triggerBounce(item.id)
    renderer.shadowMap.needsUpdate = true
    playDropSound()
  }

  function onWindowDragCancel(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return
    clearDrag()
    onLeave()
  }

  const onMove = (event: PointerEvent) => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 5) {
      press.dragged = true
    }
    if (event.pointerType !== 'touch') {
      pointer = { x: event.clientX, y: event.clientY }
      pointerMoved = true
    }
  }
  const onLeave = () => {
    pointer = null
    setHover(null)
    if (!drag) canvas.style.cursor = ''
  }
  const onDown = (event: PointerEvent) => {
    if (activeTransition) {
      finishTransition(true)
      return
    }
    if (drag || !event.isPrimary || event.button !== 0) return
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false }
    lastClick = false
    setHover(null)
    canvas.style.cursor = 'grabbing'
    const state = current()
    if (!canEdit(state)) return
    const hit = pickFurniture(event.clientX, event.clientY)
    if (!hit || !raycaster.ray.intersectPlane(floor, floorPoint)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    controls.enabled = false
    stopPreset()
    const item = state.plan!.furniture.find(({ id }) => id === hit.furnitureId)!
    const { x_cm: x, y_cm: y, roomId } = item
    const offset = furniture.getItemPosition(item.id, new THREE.Vector3()).sub(floorPoint)
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, item, offset, placement: { x, y, roomId }, moved: false }
    press = null
    window.addEventListener('pointermove', onWindowDragMove, true)
    window.addEventListener('pointerup', onWindowDragUp, true)
    window.addEventListener('pointercancel', onWindowDragCancel, true)
    popover.hidden = true
    state.selectItem(item.id, item.deviceId)
  }
  const onCancel = (event: PointerEvent) => {
    if (press?.id !== event.pointerId) return
    press = null
    onLeave()
  }
  const onUp = (event: PointerEvent) => {
    if (press?.id !== event.pointerId) return
    const down = press
    canvas.style.cursor = ''
    const moved = down.dragged || Math.hypot(event.clientX - down.x, event.clientY - down.y) >= 5
    pointerMoved = true
    const state = current()
    press = null
    if (moved) return
    const hit = pick(event.clientX, event.clientY)
    lastClick = true
    if (hit?.kind === 'opening') {
      if (state.role !== 'admin' || state.robotLocked || pendingDoor) return
      pendingDoor = true
      void state.toggleOpening(hit.openingId).finally(() => { pendingDoor = false })
    } else if (hit?.kind === 'prop') {
      playToggleSound(furniture.toggleTv())
    } else {
      state.selectItem(hit?.furnitureId ?? null, hit?.deviceId ?? null)
    }
  }
  const onDoubleClick = (event: MouseEvent) => {
    if (!lastClick) return
    const hit = pick(event.clientX, event.clientY)
    if (hit?.kind !== 'furniture' || !(hit.typeCode === 'lamp' || hit.typeCode === 'ac')) return
    const state = current()
    if (state.editing) return
    const item = state.plan!.furniture.find(({ id }) => id === hit.furnitureId)!
    monitorAction(state, item)?.run()
  }
  const onWheelInterrupt = () => {
    if (activeTransition) finishTransition(true)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && activeTransition) {
      event.preventDefault()
      finishTransition(true)
      return
    }
    if (event.key.toLowerCase() !== 'r' || event.repeat || event.metaKey || event.ctrlKey || event.altKey || drag
      || (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]'))) return
    const state = current()
    if (!canEdit(state)) return
    const item = selectedItem(state)
    if (!item || item.type_code === 'robot' || !state.onRotateFurniture) return
    event.preventDefault()
    state.onRotateFurniture(item.id)
  }

  function positionPopover() {
    const id = popover.dataset.furnitureId
    if (!id || drag || activeTransition || debugHold) {
      popover.hidden = true
      return
    }
    furniture.getItemTop(Number(id), projected).project(camera)
    popover.hidden = projected.z < -1 || projected.z > 1
    if (popover.hidden) return
    const { clientWidth: width, clientHeight: height } = host
    const x = THREE.MathUtils.clamp((projected.x + 1) * width / 2 - popover.offsetWidth / 2, 8,
      Math.max(8, width - popover.offsetWidth - 8))
    const y = THREE.MathUtils.clamp((1 - projected.y) * height / 2 - popover.offsetHeight - 9, 8,
      Math.max(8, height - popover.offsetHeight - 8))
    popover.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
  }

  canvas.addEventListener('pointerdown', onDown, true)
  canvas.addEventListener('wheel', onWheelInterrupt, { passive: true })
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp, true)
  canvas.addEventListener('pointercancel', onCancel)
  canvas.addEventListener('pointerleave', onLeave)
  canvas.addEventListener('dblclick', onDoubleClick)
  window.addEventListener('keydown', onKeyDown)
  controls.addEventListener('start', stopPreset)

  // Deterministic QA hook for keyframe auditing (no UI footprint)
  const debugWindow = window as unknown as {
    __auraIntroDebug?: {
      setProgress: (u: number, mode?: Exclude<TransitionMode, 'none'>) => void
      release: () => void
      getState: () => { active: boolean; mode: string | null; u: number }
    }
  }
  debugWindow.__auraIntroDebug = {
    setProgress(u, mode = 'intro') {
      const state = current()
      const activePlan = state.plan ?? plan
      blueprint.updateTheme(state.timeOfDay ?? timeOfDay, activePlan, guest)
      origami.setTheme(state.timeOfDay ?? timeOfDay)
      activeTransition = null
      debugHold = { u: THREE.MathUtils.clamp(u, 0, 1), mode }
      controls.enabled = false
      const overDest = overheadPlanDestination(activePlan, guest, camera, Math.max(320, host.clientWidth), Math.max(240, host.clientHeight))
      const presetDest = cameraDestination(activePlan, guest, state.preset, camera)
      const fromDest = mode === 'to-2d' ? presetDest : overDest
      const toDest = mode === 'to-2d' ? overDest : presetDest
      applyTransitionVisuals(debugHold.u, mode, elapsed, fromDest, toDest)
      architecture.updateCutaway(camera.position, controls.target, 2, debugHold.u < 0.74)
      renderer.shadowMap.needsUpdate = true
      composer.render()
    },
    release() {
      debugHold = null
      settle3D()
      const state = current()
      const presetDest = cameraDestination(state.plan ?? plan, guest, state.preset, camera)
      controls.target.copy(presetDest.target)
      camera.position.copy(presetDest.target).add(offset.setFromSpherical(presetDest.orbit))
      controls.update()
      architecture.updateCutaway(camera.position, controls.target, 2, false)
      renderer.shadowMap.needsUpdate = true
    },
    getState() {
      if (debugHold) return { active: true, mode: debugHold.mode, u: debugHold.u }
      if (!activeTransition) return { active: false, mode: null, u: 1 }
      const raw = THREE.MathUtils.clamp(activeTransition.elapsed / activeTransition.durationSec, 0, 1)
      return { active: true, mode: activeTransition.mode, u: activeTransition.mode === 'to-2d' ? 1 - raw : raw }
    },
  }

  function sync() {
    const state = current()
    const { devices, selectedFurnitureId, selectedDeviceId, robotTrack, showOverlay, robotPlan } = state
    if (drag && !canEdit(state)) {
      press = null
      clearDrag()
    }
    furniture.setEditing(state.editing ?? false)
    furniture.syncPositions(state.plan!)
    furniture.syncDeviceVisuals(devices, selectedFurnitureId, selectedDeviceId)
    furniture.setRobotPose(robotTrack?.pose)
    overlay.sync(showOverlay, robotTrack?.cleanedCells, robotTrack?.trace, robotPlan)
    pointerMoved = true
  }
  sync()
  fitCanvas()
  const resize = new ResizeObserver(fitCanvas)
  resize.observe(host)

  let previous = performance.now()
  let shadowTick = 0
  renderer.setAnimationLoop((now) => {
    const rawDt = Math.max(0, (now - previous) / 1000)
    const dt = THREE.MathUtils.clamp(rawDt, 0, 0.05)
    const transDt = THREE.MathUtils.clamp(rawDt, 0, 0.14)
    previous = now
    const state = current()
    if (!fitted || state.active === false) return
    elapsed += dt
    const motionDt = reduceMotion.matches ? 2 : dt
    const motionTime = reduceMotion.matches ? 0 : elapsed
    const lightMoved = updateMood(dt, state.timeOfDay ?? 'afternoon')

    if (debugHold) {
      composer.render(dt)
      return
    }

    if (activeTransition) {
      activeTransition.elapsed += transDt
      const raw = THREE.MathUtils.clamp(activeTransition.elapsed / activeTransition.durationSec, 0, 1)
      const u = activeTransition.mode === 'to-2d' ? 1 - raw : raw
      applyTransitionVisuals(u, activeTransition.mode, motionTime, activeTransition.fromDest, activeTransition.toDest)
      const cutaway = architecture.updateCutaway(camera.position, controls.target, motionDt, u < 0.74)
      const doors = architecture.updateDoors(motionDt, state.plan!.openings)
      shadowTick += 1
      if (cutaway || doors || lightMoved || shadowTick % 3 === 0) renderer.shadowMap.needsUpdate = true
      composer.render(dt)
      if (raw >= 1) finishTransition(false)
      return
    }

    if (settledIn2D) return

    const effects = furniture.animateEffects(motionTime, motionDt, architecture.wallHeights)
    overlay.animate(motionTime)
    updateFollow(state.followRobot ?? false)
    updateCamera(dt)
    controls.enableDamping = !reduceMotion.matches
    const cameraMoved = !drag && controls.update()
    const cutaway = architecture.updateCutaway(camera.position, controls.target, motionDt)
    const doors = architecture.updateDoors(motionDt, state.plan!.openings)
    if (cutaway || doors || effects || lightMoved) renderer.shadowMap.needsUpdate = true
    composer.render(dt)
    positionPopover()
    if (pointer && !press && !drag && (pointerMoved || ((cameraMoved || cutaway || doors || effects) && now - lastHoverCheck > 48))) {
      lastHoverCheck = now
      pointerMoved = false
      const hit = canEdit(state) ? pickFurniture(pointer.x, pointer.y) : null
      setHover(hit ?? pick(pointer.x, pointer.y))
      canvas.style.cursor = ''
      renderTooltip()
    }
  })
  return {
    sync,
    dropPosition,
    runTransition: startTransition,
    focus(preset: CameraPreset) {
      if (activeTransition) finishTransition(true)
      framingPreset = preset
      destination = cameraDestination(plan, guest, preset, camera)
    },
    dispose() {
      renderer.setAnimationLoop(null)
      if (debugWindow.__auraIntroDebug) delete debugWindow.__auraIntroDebug
      resize.disconnect()
      controls.removeEventListener('start', stopPreset)
      clearDrag()
      controls.dispose()
      canvas.removeEventListener('pointerdown', onDown, true)
      canvas.removeEventListener('wheel', onWheelInterrupt)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp, true)
      canvas.removeEventListener('pointercancel', onCancel)
      canvas.removeEventListener('pointerleave', onLeave)
      canvas.removeEventListener('dblclick', onDoubleClick)
      window.removeEventListener('keydown', onKeyDown)
      tooltip.hidden = true
      popover.hidden = true
      origami.dispose()
      blueprint.dispose()
      post.dispose()
      scene.environment = null
      radiance.dispose()
      key.shadow.dispose()
      disposeScene(scene, { ownedMaterials: furniture.materials })
      scene.clear()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}

export default function Floorplan3DCanvas(props: Props) {
  const { plan, role, preset, presetRequest, devices, selectedFurnitureId, selectedDeviceId, showOverlay,
    robotTrack, robotPlan, robotLocked, editing = false, types, transition, onRotateFurniture, onDeleteFurniture,
    onDropNewItem, onEnterEdit } = props
  const host = useRef<HTMLDivElement>(null)
  const tooltip = useRef<HTMLDivElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const runtime = useRef<ReturnType<typeof createScene>>(null)
  const lastFocusKeyRef = useRef<string | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const hasGeometry = plan !== null && (role !== 'guest' || plan.rooms.length > 0)
  const geometryKey = useMemo(() => plan && JSON.stringify([
    plan.id, plan.width_cm, plan.height_cm, plan.edit_grid_cm, plan.robot_grid_cm, plan.rooms, plan.walls, plan.dock,
    plan.openings.map(({ id, wallId, start_offset_cm, end_offset_cm }) => [id, wallId, start_offset_cm, end_offset_cm]),
    plan.furniture.map(({ id, type_code, w_cm, h_cm, deviceId, name }) => [id, type_code, w_cm, h_cm, deviceId, name]),
    types?.filter((type) => plan.furniture.some((item) => type.type_code === item.type_code))
      .map(({ type_code, category, display_name, model_url }) => [type_code, category, display_name, model_url]),
  ]), [plan, types])

  useEffect(() => { latest.current = props }, [props])
  useEffect(() => {
    if (!hasGeometry) return
    const mounted = createScene(host.current!, tooltip.current!, popover.current!, () => latest.current)
    runtime.current = mounted
    setUnavailable(mounted === null)
    return () => {
      mounted?.dispose()
      runtime.current = null
    }
  }, [geometryKey, hasGeometry, role])
  useEffect(() => {
    runtime.current?.sync()
  }, [devices, selectedFurnitureId, selectedDeviceId, showOverlay, robotTrack, robotPlan, robotLocked, plan, editing])
  useEffect(() => {
    const key = `${preset.id}:${preset.room?.id ?? ''}:${presetRequest}`
    if (lastFocusKeyRef.current === null) {
      lastFocusKeyRef.current = key
      return
    }
    if (lastFocusKeyRef.current === key) return
    lastFocusKeyRef.current = key
    runtime.current?.focus(latest.current.preset)
  }, [preset.id, preset.room?.id, presetRequest])
  useEffect(() => {
    if (transition && transition.mode !== 'none') {
      runtime.current?.runTransition(transition)
    }
  }, [transition])
  useEffect(() => {
    if (!hasGeometry || unavailable || !editing || role !== 'admin' || robotLocked || !types) return
    const cards = host.current!.closest('.sandtable')
      ?.querySelectorAll<HTMLButtonElement>(':scope > .furnish-tray .furnish-card')
    if (!cards?.length) return

    // The sibling FurnishTray renders non-robot types in catalog order.
    const trayTypes = types.filter(({ type_code }) => type_code !== 'robot')
    const listeners = new AbortController()
    cards.forEach((card, index) => {
      const typeCode = trayTypes[index].type_code
      card.draggable = !card.disabled
      card.addEventListener('dragstart', (event) => {
        const transfer = event.dataTransfer
        if (!transfer || card.disabled) {
          event.preventDefault()
          return
        }
        transfer.effectAllowed = 'copy'
        transfer.setData(FURNITURE_MIME, typeCode)
        transfer.setData('text/plain', typeCode)
      }, { signal: listeners.signal })
    })
    return () => {
      listeners.abort()
      cards.forEach((card) => card.removeAttribute('draggable'))
    }
  }, [editing, hasGeometry, robotLocked, role, types, unavailable])

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!runtime.current || !canEdit(props)) return
    const { dataTransfer } = event
    if (!dataTransfer.types.includes(FURNITURE_MIME) && !dataTransfer.types.includes('text/plain')) return
    event.preventDefault()
    dataTransfer.dropEffect = 'copy'
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!runtime.current || !canEdit(props)) return
    event.preventDefault()
    const typeCode = event.dataTransfer.getData(FURNITURE_MIME) || event.dataTransfer.getData('text/plain')
    const store = useSmartHomeStore.getState()
    const catalog = types ?? store.types
    if (!typeCode || typeCode === 'robot' || !catalog.some((type) => type.type_code === typeCode)) return
    const position = runtime.current.dropPosition(event.clientX, event.clientY)
    if (!position) return
    const { x, y, roomId } = position
    if (onDropNewItem) onDropNewItem(typeCode, x, y, roomId)
    else void store.addItemToRoom(typeCode, roomId, { x_cm: x, y_cm: y })
  }

  if (!hasGeometry) return null
  const item = selectedItem(props)
  const editActions = item && canEdit(props) && item.type_code !== 'robot'
  const canEnterEdit = item && !editing && role === 'admin' && !robotLocked && item.type_code !== 'robot'
  const action = item && !editing ? monitorAction(props, item) : undefined
  return (
    <div className="floorplan-3d" ref={host} onDragOver={onDragOver} onDrop={onDrop}>
      <div className="tooltip-3d" role="tooltip" hidden ref={tooltip} />
      <div className="world-popover-3d" role="group" aria-label={item?.name} hidden ref={popover}
        data-furniture-id={item && (editActions || action || canEnterEdit) ? item.id : undefined}>
        {item && (editActions || action || canEnterEdit) && <>
          <span title={item.name}>{item.name}</span>
          {editActions ? <>
            <button type="button" disabled={!onRotateFurniture} onClick={() => onRotateFurniture?.(item.id)}>旋转 90°</button>
            <button type="button" data-danger disabled={!onDeleteFurniture} onClick={() => onDeleteFurniture?.(item.id)}>删除</button>
          </> : <>
            {action && <button type="button" onClick={action.run}>{action.label}</button>}
            {canEnterEdit && <button type="button" onClick={onEnterEdit ?? (() => useSmartHomeStore.getState().setMode('edit'))}>移动</button>}
          </>}
        </>}
      </div>
      {unavailable && <p className="floorplan-3d-unavailable">当前浏览器无法启动 3D 沙盘，请切换至 2D 平面。</p>}
    </div>
  )
}
