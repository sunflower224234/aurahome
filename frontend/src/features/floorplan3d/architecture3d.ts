import * as THREE from 'three'
import type { FloorPlanSnapshot, Opening, Wall } from '../../types/smarthome'
import {
  TIME_OF_DAY_PRESETS, box, canvasTexture, cmToWorld, containsPoint, createFloorTextureCache, designWindows,
  floorGeometry, roomFloorAssetKey, solid, visibleBounds,
} from './sceneHelpers'
import type { FloorTextureKey, SceneAssets } from './sceneHelpers'
import { deriveFloorRoughness } from './proceduralPbr'
import type { ProceduralPbr } from './proceduralPbr'
import { easeFold } from './origamiTransition3d'

const EXTERIOR_HEIGHT = 1.62
const PARTITION_HEIGHT = 1.52
const CUT_HEIGHT = 0.42
const CAP_DEPTH = 0.032
const DOOR_SWING = THREE.MathUtils.degToRad(82)
const FLOOR_PERIOD: Record<FloorTextureKey, [number, number]> = {
  floor_oak: [2.6, 2.6],
  floor_carpet: [1.2, 1.2],
  floor_tile: [2.4, 2.4],
}
const FLOOR_FINISH: Record<FloorTextureKey, THREE.MeshPhysicalMaterialParameters> = {
  floor_oak: {
    color: '#e5d6bf', roughness: 0.92, bumpScale: 0.015, clearcoat: 0.22,
    clearcoatRoughness: 0.36, envMapIntensity: 0.72,
  },
  floor_carpet: {
    color: '#e9dfd0', roughness: 0.98, bumpScale: 0.009, sheen: 0.55, sheenRoughness: 0.85,
    sheenColor: new THREE.Color('#f6ede0'), envMapIntensity: 0.35,
  },
  floor_tile: {
    color: '#e7e3db', roughness: 0.90, bumpScale: 0.011, clearcoat: 0.16,
    clearcoatRoughness: 0.38, envMapIntensity: 0.65,
  },
}

const UP = new THREE.Vector3(0, 1, 0)

export type OpeningHit = { kind: 'opening'; openingId: string }

function outwardNormal(wall: Wall, plan: FloorPlanSnapshot, guest: boolean) {
  const { start: a, end: b } = wall
  if (a.x_cm === b.x_cm) {
    if (a.x_cm === 0) return new THREE.Vector2(-1, 0)
    if (a.x_cm === plan.width_cm) return new THREE.Vector2(1, 0)
  }
  if (a.y_cm === b.y_cm) {
    if (a.y_cm === 0) return new THREE.Vector2(0, -1)
    if (a.y_cm === plan.height_cm) return new THREE.Vector2(0, 1)
  }
  if (!guest && !wall.id.startsWith('outer-')) return null

  // A shared partition can become an exposed edge in the public-room snapshot.
  const normal = new THREE.Vector2(a.y_cm - b.y_cm, b.x_cm - a.x_cm).normalize()
  const x = (a.x_cm + b.x_cm) / 2
  const z = (a.y_cm + b.y_cm) / 2
  const plus = plan.rooms.some(({ polygon }) => containsPoint(polygon, x + normal.x * 2, z + normal.y * 2))
  const minus = plan.rooms.some(({ polygon }) => containsPoint(polygon, x - normal.x * 2, z - normal.y * 2))
  return plus === minus ? null : normal.multiplyScalar(plus ? -1 : 1)
}

function verticalSpan(mesh: THREE.Mesh, bottom: number, top: number) {
  mesh.visible = top - bottom > 0.001
  mesh.position.y = (bottom + top) / 2
  mesh.scale.y = Math.max(0.001, top - bottom)
}

type DoorMaterials = { glass: THREE.MeshPhysicalMaterial; oak: THREE.MeshPhysicalMaterial; panel: THREE.MeshPhysicalMaterial; brass: THREE.MeshPhysicalMaterial }

function verticalGrain(mesh: THREE.Mesh) {
  const uv = mesh.geometry.attributes.uv
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i), 1 - uv.getX(i))
}

function buildDoor(
  parent: THREE.Group, opening: Opening, thickness: number, fullHeight: number, swing: number,
  { oak, panel, brass, glass }: DoorMaterials,
) {
  const group = new THREE.Group()
  group.userData = { kind: 'opening', openingId: opening.id } satisfies OpeningHit
  group.position.x = opening.start_offset_cm / 100
  parent.add(group)

  const width = (opening.end_offset_cm - opening.start_offset_cm) / 100
  const jamb = Math.min(0.038, width * 0.14)
  const leafWidth = width - jamb * 2.3
  const doorHeight = fullHeight - 0.087
  const threshold = oak.clone()
  box(group, threshold, width, 0.019, thickness + 0.04, width / 2, 0.0095, 0, 0.006)

  const frame = new THREE.Group()
  group.add(frame)
  const hitProxy = new THREE.Mesh(
    new THREE.BoxGeometry(width, doorHeight, thickness + 0.08),
    new THREE.MeshBasicMaterial({
      visible: false, transparent: true, opacity: 0, depthWrite: false, colorWrite: false, side: THREE.DoubleSide,
    }),
  )
  hitProxy.position.set(width / 2, doorHeight / 2, 0)
  frame.add(hitProxy)
  for (const x of [jamb / 2, width - jamb / 2]) {
    verticalGrain(box(frame, oak, jamb, doorHeight, thickness + 0.016, x, doorHeight / 2, 0, 0.004))
  }
  box(frame, oak, width, 0.035, thickness + 0.016, width / 2, doorHeight + 0.0175, 0, 0.004)

  const hinge = new THREE.Group()
  if (opening.kind === 'sliding') {
    const travel = (width - 2 * jamb) / 2
    const rail = Math.min(0.035, travel * 0.12)
    const fixed = new THREE.Group()
    frame.add(fixed, hinge)
    fixed.position.set(width / 2, 0, 0.024)
    hinge.position.set(jamb + (opening.is_open ? travel : 0), 0, -0.024)
    for (const sash of [fixed, hinge]) {
      box(sash, glass, travel - 2 * rail, doorHeight - 0.12, 0.012, travel / 2, doorHeight / 2, 0)
      for (const x of [rail / 2, travel - rail / 2])
        box(sash, oak, rail, doorHeight - 0.04, 0.038, x, doorHeight / 2, 0, 0.003)
      for (const y of [0.04, doorHeight - 0.04])
        box(sash, oak, travel, 0.045, 0.038, travel / 2, y, 0, 0.003)
    }
    box(hinge, brass, 0.018, 0.28, 0.025, rail / 2, doorHeight * 0.48, -0.03, 0.004)
    return { hinge, frame, swing, threshold, travel, jamb }
  }
  hinge.position.x = jamb * 1.15
  hinge.rotation.y = opening.is_open ? swing * DOOR_SWING : 0
  frame.add(hinge)
  verticalGrain(box(hinge, oak, leafWidth, doorHeight - 0.032, 0.044, leafWidth / 2, doorHeight / 2 + 0.003, 0, 0.008))
  for (const side of [-1, 1]) {
    verticalGrain(box(hinge, panel, leafWidth * 0.81, doorHeight * 0.81, 0.009, leafWidth / 2, doorHeight / 2, side * 0.024, 0.004))
    const handleX = leafWidth * 0.86
    const handleY = doorHeight * 0.58
    box(hinge, brass, 0.027, 0.057, 0.012, handleX, handleY, side * 0.029, 0.005)
    box(hinge, brass, 0.017, 0.017, 0.033, handleX, handleY, side * 0.047, 0.004)
    box(hinge, brass, Math.min(0.077, leafWidth * 0.28), 0.016, 0.017,
      handleX - Math.min(0.027, leafWidth * 0.1), handleY, side * 0.062, 0.007)
  }
  return { hinge, frame, swing, threshold, travel: 0, jamb }
}

function wallContactMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color('#544235') } },
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: `
      varying vec2 contactUV;
      void main() {
        contactUV = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 color;
      varying vec2 contactUV;
      void main() {
        float across = 1.0 - smoothstep(0.0, 1.0, contactUV.y);
        float ends = smoothstep(0.0, 0.075, min(contactUV.x, 1.0 - contactUV.x));
        gl_FragColor = vec4(color, across * across * ends * 0.20);
        #include <colorspace_fragment>
      }
    `,
  })
}

function addWallContact(wall: THREE.Group, material: THREE.ShaderMaterial, x: number, width: number, thickness: number, side: number) {
  const depth = Math.min(0.32, width * 0.58)
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), material)
  mesh.rotation.set(-Math.PI / 2, 0, side > 0 ? Math.PI : 0)
  mesh.position.set(x, 0.002, side * (thickness / 2 + depth / 2 + 0.006))
  mesh.renderOrder = -3
  mesh.raycast = () => {}
  wall.add(mesh)
}

function addSunbeam(wall: THREE.Group, x: number, width: number, thickness: number, side: number) {
  const nearY = 1.29
  const nearZ = side * (thickness / 2 + 0.012)
  const travel = new THREE.Vector3()
  const half = width * 0.455
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    x - half, nearY, nearZ, x + half, nearY, nearZ,
    x - half, 0.04, nearZ, x + half, 0.04, nearZ,
  ], 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
  geometry.setIndex([0, 2, 1, 1, 2, 3])
  const uniforms = { tint: { value: new THREE.Color('#fff3d8') }, opacity: { value: 0.065 } }
  const material = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 shaftUV;
      void main() {
        shaftUV = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 tint;
      uniform float opacity;
      varying vec2 shaftUV;
      void main() {
        float sides = smoothstep(0.0, 0.24, min(shaftUV.x, 1.0 - shaftUV.x));
        float mullion = mix(0.36, 1.0, smoothstep(0.012, 0.061, abs(shaftUV.x - 0.5)));
        float fade = smoothstep(0.0, 0.14, shaftUV.y) * (1.0 - smoothstep(0.26, 1.0, shaftUV.y));
        gl_FragColor = vec4(tint, opacity * sides * mullion * fade);
        #include <colorspace_fragment>
      }
    `,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.raycast = () => {}
  mesh.frustumCulled = false
  mesh.renderOrder = 1
  wall.add(mesh)
  let gain = 1
  let heightFactor = 1
  const updateOpacity = () => {
    uniforms.opacity.value = 0.065 * heightFactor * gain
    mesh.visible = uniforms.opacity.value > 0.0001
  }
  return {
    resize(height: number) {
      heightFactor = THREE.MathUtils.smoothstep(height, 1.29, 1.53)
      updateOpacity()
    },
    setMood(tint: THREE.Color, strength: number, sun: THREE.Vector3) {
      travel.copy(sun).negate().applyAxisAngle(UP, -wall.rotation.y)
      travel.multiplyScalar((nearY - 0.04) / -travel.y)
      gain = strength * THREE.MathUtils.smoothstep(travel.z * side, 0, 0.28)
      uniforms.tint.value.copy(tint)
      updateOpacity()
      const positions = geometry.attributes.position
      positions.setXYZ(2, x + travel.x - half * 1.10, 0.04, nearZ + travel.z)
      positions.setXYZ(3, x + travel.x + half * 1.10, 0.04, nearZ + travel.z)
      positions.needsUpdate = true
    },
  }
}

function galleryPrint(botanical: boolean) {
  const map = canvasTexture(192, 224, (ctx) => {
    ctx.fillStyle = '#f7eddd'
    ctx.fillRect(0, 0, 192, 224)
    if (botanical) {
      ctx.fillStyle = '#e5c9a3'
      ctx.beginPath()
      ctx.arc(103, 105, 56, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#57634d'
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.moveTo(79, 185)
      ctx.quadraticCurveTo(132, 115, 105, 51)
      ctx.stroke()
      for (let i = 0; i < 6; i++) {
        const y = 77 + i * 16
        const x = 109 + Math.sin(i / 1.8) * 6
        const side = i % 2 === 0 ? -1 : 1
        ctx.fillStyle = i % 2 === 0 ? '#73836a' : '#a5a27b'
        ctx.beginPath()
        ctx.moveTo(x, y + 7)
        ctx.quadraticCurveTo(x + 10 * side, y - 24, x + 37 * side, y - 17)
        ctx.quadraticCurveTo(x + 29 * side, y + 4, x, y + 7)
        ctx.fill()
      }
    } else {
      ctx.fillStyle = '#ad604a'
      ctx.beginPath()
      ctx.arc(91, 97, 51, Math.PI, 0)
      ctx.lineTo(142, 173)
      ctx.lineTo(40, 173)
      ctx.fill()
      ctx.fillStyle = '#859279'
      ctx.fillRect(99, 114, 59, 65)
      ctx.fillStyle = '#efd6a8'
      ctx.beginPath()
      ctx.arc(120, 97, 30, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.strokeStyle = '#e4d5bf'
    ctx.strokeRect(15, 15, 162, 194)
  })
  return new THREE.MeshStandardMaterial({ map, roughness: 0.93 })
}

export function buildArchitecture(plan: FloorPlanSnapshot, guest: boolean, textures: ProceduralPbr, assets: SceneAssets) {
  const group = new THREE.Group()
  group.name = 'Architecture'
  const bounds = visibleBounds(plan, guest)
  const center = cmToWorld(plan, (bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2)
  const width = (bounds.right - bounds.left) / 100
  const depth = (bounds.bottom - bounds.top) / 100
  const mineral = textures.plaster()
  const plaster = new THREE.MeshPhysicalMaterial({ ...mineral, color: '#f5f1e8', roughness: 1, bumpScale: 0.004 })
  const stone = new THREE.MeshPhysicalMaterial({ ...mineral, color: '#d7cbb9', roughness: 0.98, bumpScale: 0.008 })
  const slate = new THREE.MeshPhysicalMaterial({ ...mineral, color: '#3e4f5b', roughness: 0.90, bumpScale: 0.003 })
  const frame = new THREE.MeshPhysicalMaterial({ ...mineral, color: '#efede4', roughness: 0.62, bumpScale: 0.0015 })
  const oak = new THREE.MeshPhysicalMaterial({
    ...textures.wood(), color: '#cfa97b', roughness: 1, bumpScale: 0.004,
    clearcoat: 0.14, clearcoatRoughness: 0.44,
  })
  const panel = oak.clone()
  panel.color.set('#d9b78d')
  const brass = new THREE.MeshPhysicalMaterial({
    ...textures.metal(), color: '#bb945e', metalness: 0.88, roughness: 0.24, bumpScale: 0.0012, envMapIntensity: 1.25,
  })
  const contact = wallContactMaterial()
  const glass = new THREE.MeshPhysicalMaterial({
    color: '#dce9ec', transparent: true, opacity: 0.24, roughness: 0.06,
    ior: 1.5, reflectivity: 0.92, clearcoat: 1.0, clearcoatRoughness: 0.055,
    depthWrite: false, envMapIntensity: 1.15,
  })

  // The canvas may include empty space beside a balcony. Only support actual room floors.
  // Use one geometry per layer and keep the same rim, bevel and materials as the rectangular base.
  const outlines = plan.rooms.map(({ polygon }) => new THREE.Shape(polygon.map(({ x_cm, y_cm }) =>
    new THREE.Vector2((x_cm - plan.width_cm / 2) / 100 - center.x, center.z - (y_cm - plan.height_cm / 2) / 100),
  )))
  const area = outlines.reduce((sum, shape) => sum + Math.abs(THREE.ShapeUtils.area(shape.getPoints())), 0)
  function layer(material: THREE.Material, rim: number, thickness: number, bottom: number, bevel: number) {
    if (Math.abs(area - width * depth) < 1e-6) {
      return box(group, material, width + rim * 2, thickness, depth + rim * 2,
        center.x, bottom + thickness / 2, center.z, bevel)
    }
    const geometry = new THREE.ExtrudeGeometry(outlines, {
      depth: thickness - 2 * bevel, bevelEnabled: true, bevelSegments: 3,
      bevelThickness: bevel, bevelOffset: rim - bevel, bevelSize: bevel,
    })
    geometry.rotateX(-Math.PI / 2)
    geometry.translate(0, bevel - thickness / 2, 0)
    return solid(group, geometry, material, center.x, bottom + thickness / 2, center.z)
  }
  const plinthMeshes = outlines.length ? [
    layer(stone, 0.165, 0.176, -0.22, 0.045),
    layer(oak, 0.125, 0.044, -0.044, 0.016),
  ] : []
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(width + 10, depth + 10),
    new THREE.ShadowMaterial({ color: '#3e3930', opacity: 0.14, depthWrite: false }))
  shadow.rotation.x = -Math.PI / 2
  shadow.position.set(center.x, -0.222, center.z)
  shadow.receiveShadow = true
  group.add(shadow)

  const floorMaterials = new Map<FloorTextureKey, THREE.MeshPhysicalMaterial>()
  const floorMeshes: THREE.Mesh[] = []
  const textureFor = createFloorTextureCache(assets, (key, loaded) => {
    const material = floorMaterials.get(key)!
    material.roughnessMap = deriveFloorRoughness(loaded, key)
    material.needsUpdate = true
  })
  for (const [index, room] of plan.rooms.entries()) {
    const key = roomFloorAssetKey(room.name, index)
    const geometry = floorGeometry(plan, room.polygon)
    const uv = geometry.attributes.uv
    const [periodX, periodZ] = FLOOR_PERIOD[key]
    for (let vertex = 0; vertex < uv.count; vertex++) {
      uv.setXY(vertex, uv.getX(vertex) / periodX, uv.getY(vertex) / periodZ)
    }
    if (!floorMaterials.has(key)) {
      const map = textureFor(key)
      floorMaterials.set(key, new THREE.MeshPhysicalMaterial({
        ...FLOOR_FINISH[key], map, bumpMap: map,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      }))
    }
    const floorMesh = solid(group, geometry, floorMaterials.get(key)!, 0, 0, 0)
    floorMesh.castShadow = false
    floorMeshes.push(floorMesh)
  }

  const walls: Array<(camera: THREE.Vector3, dt: number, elevation: number, forceFull: boolean) => boolean> = []
  const outerWallFolds: Array<{ group: THREE.Group; startAngle: number }> = []
  const innerWallFolds: Array<{ group: THREE.Group; startAngle: number }> = []
  const wallHeights = new Map<string, number>()
  const doors = new Map<string, ReturnType<typeof buildDoor>>()
  const beams: Array<ReturnType<typeof addSunbeam>> = []
  let prints: [THREE.MeshStandardMaterial, THREE.MeshStandardMaterial] | undefined
  for (const wall of plan.walls) {
    const wallGroup = new THREE.Group()
    wallGroup.name = wall.id
    wallGroup.position.copy(cmToWorld(plan, wall.start.x_cm, wall.start.y_cm))
    const dx = wall.end.x_cm - wall.start.x_cm
    const dz = wall.end.y_cm - wall.start.y_cm
    const length = Math.hypot(dx, dz)
    wallGroup.rotation.y = -Math.atan2(dz, dx)
    group.add(wallGroup)

    if (wall.kind === 'railing') {
      const span = length / 100
      const sections = Math.ceil(span / 1.1)
      box(wallGroup, stone, span, 0.09, 0.12, span / 2, 0.045, 0)
      box(wallGroup, slate, span, 0.045, 0.065, span / 2, 1.06, 0, 0.006)
      for (let i = 0; i <= sections; i++) {
        box(wallGroup, slate, 0.036, 1.04, 0.045, span * i / sections, 0.52, 0)
        if (i < sections) box(wallGroup, glass, span / sections - 0.036, 0.92, 0.018,
          span * (i + 0.5) / sections, 0.56, 0)
      }
      wallHeights.set(wall.id, 1.08)
      innerWallFolds.push({ group: wallGroup, startAngle: Math.PI / 2 })
      continue
    }
    const normal = outwardNormal(wall, plan, guest)
    const fullHeight = normal ? EXTERIOR_HEIGHT : PARTITION_HEIGHT
    const thickness = Math.max(wall.thickness_cm, 14) / 100
    const alongNormal = normal ? normal.dot(new THREE.Vector2(-dz, dx)) : 0
    const swing = alongNormal < 0 ? -1 : 1
    const wallDoors = plan.openings.filter(({ wallId }) => wallId === wall.id)
    const doorSpans = wallDoors.map((opening) => ({
      start: opening.start_offset_cm, end: opening.end_offset_cm, opening,
    }))
    const windows = designWindows(wall, plan, length, doorSpans).map((window) => ({ ...window, opening: null }))
    const gaps = [...doorSpans, ...windows].sort((a, b) => a.start - b.start)
    const resize: Array<(height: number) => void> = []
    const base = (x: number, width: number) => {
      for (const side of [-1, 1]) {
        if (!normal || alongNormal * side < 0) {
          box(wallGroup, oak, width, 0.08, 0.015, x, 0.04, side * (thickness / 2 + 0.006))
          addWallContact(wallGroup, contact, x, width, thickness, side)
        }
      }
    }
    const wallBlock = (start: number, end: number) => {
      const w = (end - start) / 100
      if (w <= 0) return
      const x = (start + end) / 200
      const body = box(wallGroup, plaster, w, 1, thickness, x, 0, 0)
      const cap = box(wallGroup, slate, w, CAP_DEPTH, thickness + 0.002, x, 0, 0)
      resize.push((height) => {
        verticalSpan(body, 0, height - CAP_DEPTH)
        cap.position.y = height - CAP_DEPTH / 2
      })
      base(x, w)
      if (Math.min(length, end) - Math.max(0, start) < 180) return
      for (const side of [-1, 1]) {
        const inset = thickness * 50 + 5
        const roomX = wall.start.x_cm + (dx * x * 100 - dz * inset * side) / length
        const roomZ = wall.start.y_cm + (dz * x * 100 + dx * inset * side) / length
        if (!plan.rooms.some(({ polygon }) => containsPoint(polygon, roomX, roomZ))) continue
        prints ??= [galleryPrint(false), galleryPrint(true)]
        const gallery = new THREE.Group()
        gallery.position.set(x, 1.16, side * (thickness / 2 + 0.009))
        gallery.rotation.y = side === 1 ? 0 : Math.PI
        wallGroup.add(gallery)
        prints.forEach((print, index) => {
          const frameX = index === 0 ? -0.235 : 0.235
          const frameY = index === 0 ? 0 : -0.042
          const width = index === 0 ? 0.38 : 0.32
          const height = width * 224 / 192
          box(gallery, oak, width + 0.034, height + 0.034, 0.021, frameX, frameY, 0.006, 0.005)
          const picture = solid(gallery, new THREE.PlaneGeometry(width, height), print, frameX, frameY, 0.017)
          picture.castShadow = false
        })
        resize.push((height) => {
          gallery.visible = height >= 1.15
          const scale = THREE.MathUtils.smoothstep(height, 1.15, 1.46)
          gallery.scale.setScalar(Math.max(0.001, scale))
          gallery.position.y = Math.min(1.16, height - CAP_DEPTH - 0.24 * scale)
        })
      }
    }

    let cursor = -thickness * 50
    for (const gap of gaps) {
      wallBlock(cursor, gap.start)
      cursor = gap.end
      if (gap.opening) {
        const door = buildDoor(wallGroup, gap.opening, thickness, fullHeight, gap.opening.direction === "right" ? -1 : gap.opening.direction === "left" ? 1 : swing, { oak, panel, brass, glass })
        doors.set(gap.opening.id, door)
        const lintel = box(wallGroup, plaster, (gap.end - gap.start) / 100, 1, thickness, (gap.start + gap.end) / 200, 0, 0)
        const cap = box(wallGroup, slate, (gap.end - gap.start) / 100, CAP_DEPTH, thickness + 0.002,
          (gap.start + gap.end) / 200, 0, 0)
        resize.push((height) => {
          const scale = height / fullHeight
          door.frame.scale.y = scale
          verticalSpan(lintel, (fullHeight - 0.052) * scale, height - CAP_DEPTH)
          cap.position.y = height - CAP_DEPTH / 2
        })
        continue
      }
      const w = (gap.end - gap.start) / 100
      const x = (gap.start + gap.end) / 200
      base(x, w)
      if (normal && (normal.x < 0 || normal.y < 0)) {
        const beam = addSunbeam(wallGroup, x, w, thickness, -Math.sign(alongNormal))
        beams.push(beam)
        resize.push(beam.resize)
      }
      const sillY = 0.53
      const headerY = 1.43
      const lower = box(wallGroup, plaster, w, 1, thickness, x, 0, 0)
      const header = box(wallGroup, plaster, w, 1, thickness, x, 0, 0)
      const cap = box(wallGroup, slate, w, CAP_DEPTH, thickness + 0.002, x, 0, 0)
      const sill = box(wallGroup, oak, w + 0.026, 0.026, thickness + 0.075, x, sillY, 0, 0.006)
      const pane = box(wallGroup, glass, w - 0.044, 1, 0.016, x, 0, 0)
      pane.castShadow = false
      pane.raycast = () => {}
      const mullions = [-1, 0, 1].map((offset) =>
        box(wallGroup, frame, 0.033, 1, 0.055, x + offset * (w / 2 - 0.017), 0, 0))
      const transom = box(wallGroup, frame, w, 0.029, 0.058, x, 0, 0)
      resize.push((height) => {
        const capY = height - CAP_DEPTH
        const activeSillY = height < 0.75 ? Math.min(0.16, capY * 0.42) : sillY
        const windowTop = Math.min(headerY, capY)
        verticalSpan(lower, 0, Math.min(activeSillY, capY))
        verticalSpan(header, headerY, capY)
        cap.position.y = height - CAP_DEPTH / 2
        sill.position.y = activeSillY
        sill.visible = transom.visible = windowTop - activeSillY > 0.045
        transom.position.y = windowTop - 0.0145
        verticalSpan(pane, activeSillY + 0.013, windowTop - 0.02)
        for (const mullion of mullions) verticalSpan(mullion, activeSillY + 0.012, windowTop)
      })
    }
    wallBlock(cursor, length + thickness * 50)
    resize.forEach((update) => update(fullHeight))
    wallHeights.set(wall.id, fullHeight)

    if (normal) {
      outerWallFolds.push({ group: wallGroup, startAngle: (alongNormal >= 0 ? 1 : -1) * (Math.PI / 2) })
      let height = fullHeight
      walls.push((direction, dt, elevation, forceFull) => {
        const facing = (direction.x * normal.x + direction.z * normal.y)
          / Math.max(0.001, Math.hypot(direction.x, direction.z))
        const cut = THREE.MathUtils.smoothstep(facing, 0.025, 0.36)
        const target = forceFull ? fullHeight : THREE.MathUtils.lerp(fullHeight, CUT_HEIGHT, Math.max(cut, elevation))
        if (height === target) return false
        height = Math.abs(height - target) < 0.001 ? target : THREE.MathUtils.damp(height, target, 10, dt)
        wallHeights.set(wall.id, height)
        resize.forEach((update) => update(height))
        return true
      })
    } else {
      innerWallFolds.push({ group: wallGroup, startAngle: Math.PI / 2 })
    }
  }

  const direction = new THREE.Vector3()
  const afternoon = TIME_OF_DAY_PRESETS.afternoon
  const defaultSun = new THREE.Vector3(...afternoon.sunPosition)
  return {
    group, center, width, depth, wallHeights,
    setFold(outerU: number, innerU: number, floorU: number) {
      const applyWallList = (list: Array<{ group: THREE.Group; startAngle: number }>, progress: number) => {
        const count = Math.max(1, list.length)
        list.forEach(({ group: wg, startAngle }, idx) => {
          const stagger = count > 1 ? (idx / (count - 1)) * 0.24 : 0
          const localU = THREE.MathUtils.clamp((progress - stagger) / (1 - stagger), 0, 1)
          if (localU <= 0.002) {
            wg.visible = false
            wg.rotation.x = startAngle * 0.62
            wg.scale.set(1, 0.001, 1)
            return
          }
          wg.visible = true
          if (localU >= 0.999) {
            wg.rotation.x = 0
            wg.scale.set(1, 1, 1)
          } else {
            const ef = easeFold(localU)
            // Fold cleanly while retracting height smoothly into the blueprint wall footprint (zero pop at localU -> 0)
            wg.rotation.x = THREE.MathUtils.lerp(startAngle * 0.62, 0, ef)
            const heightScale = Math.max(0.001, THREE.MathUtils.smoothstep(localU, 0.0, 0.48))
            wg.scale.set(1, heightScale, 1)
          }
        })
      }
      applyWallList(outerWallFolds, outerU)
      applyWallList(innerWallFolds, innerU)
      const f = easeFold(floorU)
      // Smooth architectural tracing-paper dissolve between white clay floor and cobalt blueprint grid underneath (zero 1-frame flash!)
      const floorAlpha = THREE.MathUtils.clamp(f, 0, 1)
      const floorOpaque = floorAlpha >= 0.995
      const showFloor = floorAlpha > 0.004
      for (const mat of floorMaterials.values()) {
        mat.transparent = !floorOpaque
        mat.opacity = floorOpaque ? 1 : floorAlpha
        mat.depthWrite = floorAlpha > 0.72
      }
      for (const fm of floorMeshes) {
        fm.visible = showFloor
        fm.position.y = 0
      }
      const plinthTuck = THREE.MathUtils.smoothstep(floorU, 0.02, 0.55)
      for (const pm of plinthMeshes) {
        pm.visible = plinthTuck > 0.01
        const xz = THREE.MathUtils.lerp(0.96, 1, plinthTuck)
        pm.scale.set(xz, Math.max(0.001, plinthTuck), xz)
      }
      shadow.visible = floorU > 0.25
    },
    setSunMood(tint: THREE.Color, gain: number, sun = defaultSun) {
      for (const beam of beams) beam.setMood(tint, gain, sun)
    },
    updateCutaway(camera: THREE.Vector3, target: THREE.Vector3, dt: number, forceFull = false) {
      direction.subVectors(camera, target).normalize()
      const vertical = Math.abs(direction.y)
      const elevation = THREE.MathUtils.smoothstep(vertical, 0.92, 0.985)
      let changed = false
      for (const update of walls) changed = update(direction, dt, elevation, forceFull) || changed
      return changed
    },
    setHovered(openingId: string | null) {
      for (const [id, { threshold }] of doors) threshold.color.set(id === openingId ? '#5b8b86' : '#cfa97b')
    },
    updateDoors(dt: number, openings: Opening[]) {
      let changed = false
      for (const opening of openings) {
        const { hinge, swing, travel, jamb } = doors.get(opening.id)!
        if (travel) {
          const x = jamb + (opening.is_open ? travel : 0)
          if (hinge.position.x === x) continue
          hinge.position.x = Math.abs(hinge.position.x - x) < 0.001 ? x : THREE.MathUtils.damp(hinge.position.x, x, 12, dt)
          changed = true
          continue
        }
        const angle = opening.is_open ? DOOR_SWING * swing : 0
        if (hinge.rotation.y === angle) continue
        hinge.rotation.y = Math.abs(hinge.rotation.y - angle) < 0.001
          ? angle
          : THREE.MathUtils.damp(hinge.rotation.y, angle, 12, dt)
        changed = true
      }
      return changed
    },
  }
}
