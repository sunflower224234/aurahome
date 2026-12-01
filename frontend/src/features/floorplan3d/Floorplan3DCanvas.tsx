import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import type { DeviceProjection, FloorPlanSnapshot, RobotPlanResponse, RobotTrack, Role, Room } from '../../types/smarthome'
import { ENUM_LABELS, ROBOT_STATE_LABELS } from '../../utils/labels'
import { buildArchitecture } from './architecture3d'
import type { OpeningHit } from './architecture3d'
import { buildFurniture } from './furniture3d'
import type { FurnitureHit } from './furniture3d'
import { buildCleaningOverlay } from './cleaningOverlay3d'
import { createProceduralPbr } from './proceduralPbr'
import { ARCH_SUN, cmToWorld, createArchEnvironment, disposeScene, polygonBounds, visibleBounds } from './sceneHelpers'

export type CameraPresetId = 'overview' | 'living' | 'bedroom' | 'study' | 'top'
export type CameraPreset = { id: CameraPresetId; room?: Room }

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
  sendDeviceCommand: (deviceId: string, capability: string, value: boolean) => Promise<void>
}

type Hit = OpeningHit | FurnitureHit
type CameraDestination = { target: THREE.Vector3; orbit: THREE.Spherical }
const MIN_DISTANCE = 4.5
const MAX_DISTANCE = 18.5
const FIELD_OF_VIEW = 35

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

function createScene(host: HTMLDivElement, tooltip: HTMLDivElement, current: () => Props) {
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
  renderer.toneMappingExposure = 1.0
  renderer.shadowMap.enabled = true
  // Three r187 folds the old PCFSoftShadowMap path into PCFShadowMap.
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  canvas.setAttribute('aria-label', '户型 3D 沙盘')
  canvas.setAttribute('role', 'img')
  host.prepend(canvas)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 0.08, 70)
  const radiance = createArchEnvironment(renderer)
  scene.environment = radiance.texture
  scene.environmentIntensity = 0.68

  const pbr = createProceduralPbr()
  const architecture = buildArchitecture(plan, guest, pbr)
  const furniture = buildFurniture(plan, pbr)
  const overlay = buildCleaningOverlay(plan)
  scene.add(architecture.group, furniture.group, overlay.group)
  // Three uses the scene IBL gain for implicit maps. Give the glossy finishes
  // an explicit map so their individual gains can be applied as well.
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || !(object.material instanceof THREE.MeshPhysicalMaterial)) return
    const material = object.material
    if (material.envMapIntensity === 1 || material.envMap) return
    material.envMap = radiance.texture
    material.envMapIntensity *= scene.environmentIntensity
  })
  const { center, width, depth } = architecture
  const key = new THREE.DirectionalLight('#fff0d6', 2.05)
  key.castShadow = true
  key.position.copy(center).add(ARCH_SUN)
  key.target.position.copy(center)
  key.shadow.mapSize.set(4096, 4096)
  key.shadow.bias = -0.00025
  key.shadow.normalBias = 0.018
  key.shadow.radius = 2.6
  const shadowBounds = Math.hypot(width, depth) * 0.5 + 1.7
  Object.assign(key.shadow.camera, {
    left: -shadowBounds, right: shadowBounds, top: shadowBounds, bottom: -shadowBounds, near: 0.5, far: 36,
  })
  key.shadow.camera.updateProjectionMatrix()
  const fill = new THREE.DirectionalLight('#ffe4bc', 0.30)
  fill.position.copy(center).add(new THREE.Vector3(5.5, 4.5, 5.5))
  fill.target.position.copy(center)
  scene.add(new THREE.HemisphereLight('#eef5fb', '#c69f6f', 0.54), key, key.target, fill, fill.target)
  const post = createPostProcessing(renderer, scene, camera)
  const { composer } = post

  camera.position.set(0, 10, 6)
  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.dampingFactor = 0.07
  controls.minPolarAngle = 0.12
  controls.maxPolarAngle = Math.PI * 0.43
  controls.minDistance = MIN_DISTANCE
  controls.maxDistance = MAX_DISTANCE

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let destination: CameraDestination | null = null
  let framingPreset: CameraPreset | null = props.preset
  const orbit = new THREE.Spherical()
  const offset = new THREE.Vector3()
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
    const density = Math.min(window.devicePixelRatio, 1.75)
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
      architecture.updateCutaway(camera.position, controls.target, 2)
      furniture.animateEffects(0, 2, architecture.wallHeights)
      renderer.shadowMap.needsUpdate = true
      fitted = true
    }
    composer.render()
  }

  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  const pickable = [architecture.group, furniture.group]
  let hovered: Hit | null = null
  let pointer: { x: number; y: number } | null = null
  let press: { id: number; x: number; y: number; dragged: boolean } | null = null
  let lastClick = false
  let lastHoverCheck = -Infinity
  let pointerMoved = false
  let pendingDoor = false

  function pick(x: number, y: number) {
    const rect = canvas.getBoundingClientRect()
    ndc.set((x - rect.left) / rect.width * 2 - 1, 1 - (y - rect.top) / rect.height * 2)
    raycaster.setFromCamera(ndc, camera)
    for (const { object } of raycaster.intersectObjects(pickable, true)) {
      const result = hitFrom(object)
      if (result.visible) return result.hit
    }
    return null
  }

  function setHover(next: Hit | null) {
    if (hovered === next) return
    hovered = next
    furniture.setHovered(next && next.kind !== 'opening' ? next : null)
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
    canvas.style.cursor = hovered.kind === 'opening' && (state.role !== 'admin' || state.robotLocked) ? 'grab' : 'pointer'
  }

  const stopPreset = () => {
    destination = null
    framingPreset = null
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
    canvas.style.cursor = ''
  }
  const onDown = (event: PointerEvent) => {
    press = event.isPrimary && event.button === 0
      ? { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false } : null
    lastClick = false
    setHover(null)
    canvas.style.cursor = 'grabbing'
  }
  const onCancel = () => {
    press = null
    onLeave()
  }
  const onUp = (event: PointerEvent) => {
    const down = press
    press = null
    canvas.style.cursor = ''
    if (!down || down.id !== event.pointerId || down.dragged
      || Math.hypot(event.clientX - down.x, event.clientY - down.y) >= 5) return
    const hit = pick(event.clientX, event.clientY)
    lastClick = true
    pointerMoved = true
    const state = current()
    if (hit?.kind === 'opening') {
      if (state.role !== 'admin' || state.robotLocked || pendingDoor) return
      pendingDoor = true
      void state.toggleOpening(hit.openingId).finally(() => { pendingDoor = false })
    } else {
      state.selectItem(hit?.furnitureId ?? null, hit?.deviceId ?? null)
    }
  }
  const onDoubleClick = (event: MouseEvent) => {
    if (!lastClick) return
    const hit = pick(event.clientX, event.clientY)
    if (!hit || hit.kind === 'opening' || hit.deviceId === null) return
    const state = current()
    if (!(hit.typeCode === 'lamp' || (hit.typeCode === 'ac' && state.role !== 'guest'))) return
    const power = state.devices[hit.deviceId]?.current_state.power
    if (typeof power === 'boolean') void state.sendDeviceCommand(hit.deviceId, 'power', !power)
  }
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', onCancel)
  canvas.addEventListener('pointerleave', onLeave)
  canvas.addEventListener('dblclick', onDoubleClick)
  controls.addEventListener('start', stopPreset)

  function sync() {
    const { devices, selectedFurnitureId, selectedDeviceId, robotTrack, showOverlay, robotPlan } = current()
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
  let elapsed = 0
  renderer.setAnimationLoop((now) => {
    const dt = THREE.MathUtils.clamp((now - previous) / 1000, 0, 0.05)
    previous = now
    if (!fitted) return
    elapsed += dt
    updateCamera(dt)
    const cameraMoved = controls.update()
    const cutaway = architecture.updateCutaway(camera.position, controls.target, dt)
    const doors = architecture.updateDoors(dt, current().plan!.openings)
    const effects = furniture.animateEffects(reduceMotion.matches ? 0 : elapsed, dt, architecture.wallHeights)
    if (cutaway || doors || effects) renderer.shadowMap.needsUpdate = true
    composer.render(dt)
    if (pointer && !press && (pointerMoved || ((cameraMoved || cutaway || doors || effects) && now - lastHoverCheck > 48))) {
      lastHoverCheck = now
      pointerMoved = false
      setHover(pick(pointer.x, pointer.y))
      canvas.style.cursor = ''
      renderTooltip()
    }
  })
  return {
    sync,
    focus(preset: CameraPreset) {
      framingPreset = preset
      destination = cameraDestination(plan, guest, preset, camera)
    },
    dispose() {
      renderer.setAnimationLoop(null)
      resize.disconnect()
      controls.removeEventListener('start', stopPreset)
      controls.dispose()
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onCancel)
      canvas.removeEventListener('pointerleave', onLeave)
      canvas.removeEventListener('dblclick', onDoubleClick)
      tooltip.hidden = true
      post.dispose()
      scene.environment = null
      radiance.dispose()
      key.shadow.dispose()
      disposeScene(scene)
      scene.clear()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}

export default function Floorplan3DCanvas(props: Props) {
  const { plan, role, preset, presetRequest, devices, selectedFurnitureId, selectedDeviceId, showOverlay, robotTrack, robotPlan, robotLocked } = props
  const host = useRef<HTMLDivElement>(null)
  const tooltip = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const runtime = useRef<ReturnType<typeof createScene>>(null)
  const [unavailable, setUnavailable] = useState(false)
  const hasGeometry = plan !== null && (role !== 'guest' || plan.rooms.length > 0)
  const geometryKey = useMemo(() => plan && JSON.stringify([
    plan.id, plan.width_cm, plan.height_cm, plan.robot_grid_cm, plan.rooms, plan.walls, plan.furniture, plan.dock,
    plan.openings.map(({ id, wallId, start_offset_cm, end_offset_cm }) => [id, wallId, start_offset_cm, end_offset_cm]),
  ]), [plan])

  useEffect(() => { latest.current = props }, [props])
  useEffect(() => {
    if (!hasGeometry) return
    const mounted = createScene(host.current!, tooltip.current!, () => latest.current)
    runtime.current = mounted
    setUnavailable(mounted === null)
    return () => {
      mounted?.dispose()
      runtime.current = null
    }
  }, [geometryKey, hasGeometry, role])
  useEffect(() => {
    runtime.current?.sync()
  }, [devices, selectedFurnitureId, selectedDeviceId, showOverlay, robotTrack, robotPlan, robotLocked, plan])
  useEffect(() => {
    runtime.current?.focus(latest.current.preset)
  }, [preset.id, preset.room?.id, presetRequest])

  if (!hasGeometry) return null
  return (
    <div className="floorplan-3d" ref={host}>
      <div className="tooltip-3d" role="tooltip" hidden ref={tooltip} />
      {unavailable && <p className="floorplan-3d-unavailable">当前浏览器无法启动 3D 沙盘，请切换至 2D 平面。</p>}
    </div>
  )
}
