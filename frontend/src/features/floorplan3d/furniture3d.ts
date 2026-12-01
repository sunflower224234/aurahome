import * as THREE from 'three'
import type { DeviceProjection, FloorPlanSnapshot, PlacedFurniture, RobotPose, Room } from '../../types/smarthome'
import { boundsOverlap, dockClearance, findRoomLabelBounds, furnitureBounds, segmentIntersectsBounds } from '../floorplan/furnitureGeometry'
import { box, cmToWorld, containsPoint, floorGeometry, kelvinToHex, polygonBounds, solid } from './sceneHelpers'
import type { ProceduralPbr } from './proceduralPbr'

export type FurnitureHit = {
  kind: 'furniture' | 'robot'
  furnitureId: number | null
  deviceId: string | null
  name: string
  typeCode: string
}
type State = DeviceProjection['current_state']
type Materials = ReturnType<typeof makeMaterials>

function makeMaterials(textures: ProceduralPbr) {
  const wood = textures.wood()
  const fabric = textures.fabric()
  const mineral = textures.plaster()
  const brushed = textures.metal()
  const oak = (color: string) => new THREE.MeshPhysicalMaterial({
    ...wood, color, roughness: 1, bumpScale: 0.004, clearcoat: 0.16, clearcoatRoughness: 0.40,
  })
  const textile = (color: string, sheenColor = '#faf1e2') => new THREE.MeshPhysicalMaterial({
    ...fabric, color, roughness: 1, bumpScale: 0.003, sheen: 0.68, sheenRoughness: 0.74,
    sheenColor: new THREE.Color(sheenColor),
  })
  const metal = (color: string) => new THREE.MeshPhysicalMaterial({
    ...brushed, color, metalness: 0.88, roughness: 0.24, bumpScale: 0.0009, envMapIntensity: 1.25,
    anisotropy: 0.52,
  })
  const matte = (color: string, roughness: number, bumpScale: number) =>
    new THREE.MeshPhysicalMaterial({ ...mineral, color, roughness, bumpScale })
  return {
    oak: oak('#cda576'),
    oakEdge: oak('#b98d61'),
    grain: oak('#ddbb90'),
    linen: textile('#e5ddd0'),
    cream: textile('#f0e9dc'),
    sand: textile('#ceb595'),
    sage: textile('#8da694', '#adc0ad'),
    sageFold: textile('#98af9b', '#b1c6ad'),
    white: new THREE.MeshPhysicalMaterial({
      color: '#f6f7f5', roughness: 0.26, clearcoat: 0.78, clearcoatRoughness: 0.12, envMapIntensity: 1.15,
      bumpMap: mineral.bumpMap, bumpScale: 0.0004,
    }),
    sheets: textile('#faf8f1'),
    brass: metal('#bc995f'),
    silver: metal('#c4ccca'),
    petrol: matte('#2c646b', 0.64, 0.001),
    graphite: matte('#3f494c', 0.82, 0.001),
    stone: matte('#c8cec5', 0.83, 0.0035),
    terracotta: matte('#b3765a', 0.99, 0.0075),
    soil: matte('#64523e', 1, 0.008),
    contact: new THREE.MeshBasicMaterial({
      color: '#524031', alphaMap: textures.contact(), transparent: true, opacity: 0.28, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }),
  }
}

function contactPad(group: THREE.Group, m: Materials, w: number, d: number) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), m.contact)
  mesh.rotation.x = -Math.PI / 2
  mesh.position.y = 0.0025 - group.position.y
  mesh.renderOrder = -2
  mesh.raycast = () => {}
  group.add(mesh)
  return mesh
}

function cylinder(
  group: THREE.Object3D, material: THREE.Material, top: number, bottom: number, height: number,
  x: number, y: number, z: number, segments = 24,
) {
  return solid(group, new THREE.CylinderGeometry(top, bottom, height, segments), material, x, y, z)
}

function sofa(group: THREE.Group, w: number, d: number, m: Materials) {
  box(group, m.oakEdge, w * 0.98, 0.082, d * 0.96, 0, 0.085, 0, 0.027)
  box(group, m.linen, w, 0.25, d, 0, 0.245, 0, 0.065)
  box(group, m.linen, w, 0.46, d * 0.23, 0, 0.54, d * 0.37, 0.068)
  for (const sign of [-1, 1]) {
    box(group, m.linen, w * 0.09, 0.30, d * 0.94, sign * w * 0.45, 0.43, 0, 0.053)
  }
  for (const [index, fabric] of [m.sage, m.sand, m.cream].entries()) {
    const x = (index - 1) * w * 0.268
    box(group, m.cream, w * 0.262, 0.15, d * 0.68, x, 0.414, -d * 0.11, 0.062)
    const back = box(group, m.linen, w * 0.259, 0.31, d * 0.17, x, 0.587, d * 0.27, 0.056)
    back.rotation.x = 0.16
    const pillow = box(group, fabric, Math.min(0.32, w * 0.19), 0.29, d * 0.15,
      x + (index === 1 ? 0.07 : 0), 0.59, d * (index === 0 ? 0.045 : 0.10), 0.059)
    pillow.rotation.set(0.33 + index * 0.07, 0, [0.24, -0.12, -0.30][index])
  }
}

function duvetGeometry(w: number, d: number) {
  const columns = 22
  const rows = 18
  const vertices: number[] = []
  const uv: number[] = []
  const indices: number[] = []
  for (let j = 0; j <= rows; j++) {
    const t = j / rows
    for (let i = 0; i <= columns; i++) {
      const u = 2 * i / columns - 1
      const drop = Math.pow(Math.abs(u), 21) * 0.13 + Math.pow(t, 19) * 0.085
      const fold = 0.048 * Math.exp(-Math.pow((t - 0.13 - u * 0.07) * 23, 2))
      const creases = Math.sin(u * 11 + t * 8) * Math.sin(t * 10) * 0.012
      vertices.push(
        u * w * 0.5,
        0.51 - drop + fold + creases,
        d * (-0.18 + t * 0.66 + 0.018 * Math.sin(u * 4) * (1 - t)),
      )
      uv.push(i / columns * w * 1.45, t * d * 0.95)
      if (j === rows || i === columns) continue
      const a = j * (columns + 1) + i
      indices.push(a, a + columns + 1, a + 1, a + 1, a + columns + 1, a + columns + 2)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function bed(group: THREE.Group, w: number, d: number, m: Materials) {
  const mattress = w * 0.67
  const side = w * 0.15
  box(group, m.oak, mattress + w * 0.028, 0.20, d * 0.98, 0, 0.184, 0, 0.025)
  box(group, m.sheets, mattress, 0.20, d * 0.94, 0, 0.374, 0.007, 0.055)
  box(group, m.oakEdge, mattress + w * 0.06, 0.055, 0.073, 0, 0.92, -d * 0.455, 0.012)
  box(group, m.oak, mattress + w * 0.06, 0.13, 0.047, 0, 0.42, -d * 0.456, 0.012)
  for (let index = -4; index <= 4; index++) {
    box(group, m.oak, mattress * 0.088, 0.48, 0.052, index * mattress * 0.117, 0.66, -d * 0.455, 0.009)
  }
  for (const sign of [-1, 1]) {
    const x = sign * (w - side) / 2
    box(group, m.oak, side, 0.33, d * 0.23, x, 0.205, -d * 0.36, 0.017)
    box(group, m.grain, side * 0.9, 0.105, 0.018, x, 0.255, -d * 0.241, 0.006)
    box(group, m.brass, side * 0.32, 0.013, 0.017, x, 0.255, -d * 0.233, 0.005)
    box(group, m.sheets, mattress * 0.45, 0.16, d * 0.22, sign * mattress * 0.244, 0.53, -d * 0.298, 0.064)
      .rotation.y = sign * 0.1
  }
  box(group, m.sage, mattress * 0.31, 0.12, d * 0.15, 0.04 * w, 0.54, -d * 0.18, 0.047)
    .rotation.y = -0.17
  const cloth = m.sageFold.clone()
  cloth.side = THREE.DoubleSide
  solid(group, duvetGeometry(mattress + w * 0.069, d), cloth, 0, 0, 0)
}

function mug(group: THREE.Object3D, m: Materials, x: number, y: number, z: number, size: number) {
  cylinder(group, m.cream, size * 0.49, size * 0.41, size, x, y + size / 2, z)
  cylinder(group, m.soil, size * 0.38, size * 0.38, 0.002, x, y + size, z)
  solid(group, new THREE.TorusGeometry(size * 0.27, size * 0.075, 8, 16), m.cream,
    x + size * 0.46, y + size * 0.56, z)
}

function desk(group: THREE.Group, w: number, d: number, m: Materials) {
  box(group, m.oak, w, 0.054, d * 0.72, 0, 0.693, d * 0.13, 0.018)
  const pedestal = w * 0.32
  box(group, m.oak, pedestal, 0.62, d * 0.65, w * 0.32, 0.344, d * 0.14, 0.014)
  for (const y of [0.19, 0.37, 0.55]) {
    box(group, m.grain, pedestal * 0.94, 0.166, 0.02, w * 0.32, y, -d * 0.19, 0.006)
    box(group, m.brass, pedestal * 0.32, 0.015, 0.02, w * 0.32, y + 0.036, -d * 0.21, 0.005)
  }
  for (const z of [-0.15, 0.41]) {
    box(group, m.oakEdge, w * 0.044, 0.66, d * 0.07, -w * 0.44, 0.33, d * z, 0.007)
  }
  const chair = new THREE.Group()
  chair.position.set(-w * 0.12, 0, -d * 0.18)
  group.add(chair)
  const cw = Math.min(w * 0.38, 0.44)
  box(chair, m.sand, cw, 0.073, d * 0.46, 0, 0.409, 0, 0.034)
  for (const x of [-0.36, 0.36]) {
    for (const z of [-0.17, 0.17]) {
      const leg = cylinder(chair, m.oakEdge, 0.017, 0.012, 0.38, x * cw, 0.19, z * d, 10)
      leg.rotation.z = -Math.sign(x) * 0.12
    }
    cylinder(chair, m.oak, 0.015, 0.016, 0.36, x * cw, 0.59, -d * 0.20, 10).rotation.x = 0.13
  }
  const backCurve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(-cw / 2, 0.75, -d * 0.16),
    new THREE.Vector3(0, 0.77, -d * 0.34),
    new THREE.Vector3(cw / 2, 0.75, -d * 0.16),
  )
  solid(chair, new THREE.TubeGeometry(backCurve, 12, 0.033, 8, false), m.oak, 0, 0, 0)
  const laptopWidth = w * 0.29
  const laptopDepth = d * 0.36
  const lx = -w * 0.16
  box(group, m.silver, laptopWidth, 0.015, laptopDepth, lx, 0.729, d * 0.11, 0.006)
  box(group, m.graphite, laptopWidth * 0.81, 0.003, laptopDepth * 0.56, lx, 0.738, d * 0.145, 0.001)
  const lid = new THREE.Group()
  lid.position.set(lx, 0.73, d * 0.11 + laptopDepth / 2)
  lid.rotation.x = 0.25
  group.add(lid)
  box(lid, m.silver, laptopWidth, laptopDepth * 0.87, 0.014, 0, laptopDepth * 0.435, 0, 0.006)
  const screen = new THREE.MeshStandardMaterial({ color: '#637f83', emissive: '#9cbec0', emissiveIntensity: 0.27, roughness: 0.53 })
  box(lid, screen, laptopWidth * 0.91, laptopDepth * 0.76, 0.003, 0, laptopDepth * 0.45, -0.008, 0.001)
  mug(group, m, -w * 0.37, 0.72, d * 0.27, Math.min(0.083, d * 0.16))
}

function coffeeTable(group: THREE.Group, w: number, d: number, m: Materials) {
  box(group, m.oak, w, 0.068, d, 0, 0.432, 0, 0.043)
  box(group, m.oakEdge, w * 0.9, 0.045, d * 0.81, 0, 0.383, 0, 0.019)
  for (const x of [-0.36, 0.36]) {
    for (const z of [-0.34, 0.34]) {
      const leg = cylinder(group, m.oakEdge, 0.034, 0.019, 0.38, x * w, 0.19, z * d, 12)
      leg.rotation.z = -Math.sign(x) * 0.12
    }
  }
  box(group, m.cream, w * 0.28, 0.024, d * 0.45, -w * 0.22, 0.478, 0, 0.027)
  mug(group, m, -w * 0.23, 0.49, 0, Math.min(w * 0.1, d * 0.17))
  box(group, m.petrol, w * 0.24, 0.022, d * 0.39, w * 0.24, 0.477, d * 0.06, 0.004).rotation.y = -0.11
  box(group, m.sheets, w * 0.205, 0.018, d * 0.34, w * 0.24, 0.496, d * 0.055, 0.002).rotation.y = 0.17
  box(group, m.sand, w * 0.21, 0.005, d * 0.35, w * 0.24, 0.507, d * 0.055, 0.002).rotation.y = 0.17
}

const AC_COLORS: Record<string, string> = { cool: '#86c4df', heat: '#ffb85c', dry: '#95cbb3' }

function animatedRibbon(group: THREE.Group, w: number, d: number, strand: number) {
  const steps = 24
  const positions: number[] = []
  const uv: number[] = []
  const indices: number[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    for (const side of [-1, 1]) {
      positions.push(
        strand * (w * 0.22 + t * t * 0.49) + side * (0.06 + t * 0.13) * Math.sqrt(w),
        1.14 - 0.78 * Math.pow(t, 1.42),
        d * 0.42 + t * (1.32 + w * 0.35),
      )
      uv.push(t, (side + 1) / 2)
    }
    if (i < steps) indices.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geometry.setIndex(indices)
  const uniforms = { time: { value: 0 }, color: { value: new THREE.Color(AC_COLORS.cool) }, strength: { value: 0 } }
  const material = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `
      uniform float time;
      varying vec2 ribbonUV;
      void main() {
        ribbonUV = uv;
        vec3 p = position;
        p.x += sin(uv.x * 6.0 - time * 1.6 + ${strand}.0) * uv.x * 0.09;
        p.y += cos(uv.x * 5.0 - time * 1.4) * uv.x * 0.05;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 color;
      uniform float time;
      uniform float strength;
      varying vec2 ribbonUV;
      void main() {
        float t = ribbonUV.x;
        float feather = sin(ribbonUV.y * 3.14159);
        float taper = smoothstep(0.0, 0.19, t) * (1.0 - smoothstep(0.30, 1.0, t));
        float pulse = 0.78 + 0.22 * sin(t * 11.0 - time * 2.4);
        gl_FragColor = vec4(color, feather * taper * pulse * strength * 0.38);
        #include <colorspace_fragment>
      }
    `,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.raycast = () => {}
  group.add(mesh)
  return { mesh, uniforms }
}

function airConditioner(group: THREE.Group, w: number, d: number, m: Materials, front: number) {
  const body = new THREE.Group()
  body.rotation.y = front < 0 ? Math.PI : 0
  group.add(body)
  const depth = Math.min(d, 0.29)
  box(body, m.white, w, 0.242, depth, 0, 1.24, 0, 0.055)
  box(body, m.sheets, w * 0.92, 0.122, 0.035, 0, 1.276, depth * 0.47, 0.015)
  box(body, m.graphite, w * 0.85, 0.034, 0.024, 0, 1.175, depth * 0.49, 0.009)
  box(body, m.silver, w * 0.8, 0.006, 0.022, 0, 1.177, depth * 0.511)
  const led = new THREE.MeshStandardMaterial({ color: '#aebdb8', emissive: AC_COLORS.cool, emissiveIntensity: 0 })
  box(body, led, w * 0.091, 0.008, 0.008, w * 0.34, 1.237, depth * 0.55, 0.003)
  const ribbons = [-1, 0, 1].map((strand) => animatedRibbon(body, w, depth, strand))
  return { led, ribbons, power: 0, color: new THREE.Color(AC_COLORS.cool) }
}

function shadeGeometry(radius: number, height: number) {
  const geometry = new THREE.CylinderGeometry(radius * 0.69, radius, height, 72, 1, true)
  const positions = geometry.attributes.position
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i)
    const z = positions.getZ(i)
    const fold = 1 + 0.07 * Math.cos(Math.atan2(z, x) * 18)
    positions.setX(i, x * fold)
    positions.setZ(i, z * fold)
  }
  geometry.computeVertexNormals()
  return geometry
}

function lamp(
  group: THREE.Group, item: PlacedFurniture, plan: FloorPlanSnapshot, room: Room,
  radius: number, m: Materials, halationAlpha: THREE.Texture,
) {
  const floor = item.name.includes('落地')
  const deskLamp = item.name.includes('台灯')
  const sourceY = floor ? 1.16 : deskLamp ? 0.99 : 1.48
  const bulb = new THREE.MeshStandardMaterial({ color: '#fff5dd', emissive: '#ffb85c', emissiveIntensity: 0, roughness: 0.46 })
  let shade: THREE.MeshPhysicalMaterial | undefined
  if (floor || deskLamp) {
    const baseY = floor ? 0 : 0.72
    const shadeHeight = floor ? 0.20 : 0.13
    const shadeRadius = radius * (floor ? 0.98 : 0.85)
    const stemHeight = sourceY - baseY - 0.045
    cylinder(group, m.brass, radius * 0.75, radius * 0.81, 0.028, 0, baseY + 0.014, 0)
    cylinder(group, m.brass, 0.012, 0.014, stemHeight, 0, baseY + stemHeight / 2, 0, 16)
    shade = m.cream.clone()
    shade.color.set('#e8dac2')
    shade.emissive.set('#ffb85c')
    shade.emissiveIntensity = 0
    shade.side = THREE.DoubleSide
    solid(group, shadeGeometry(shadeRadius, shadeHeight), shade, 0, sourceY + 0.06, 0)
    for (const side of [-1, 1]) {
      const rim = solid(group, new THREE.TorusGeometry(shadeRadius * (side > 0 ? 0.69 : 1), 0.004, 6, 36),
        m.brass, 0, sourceY + 0.06 + side * shadeHeight / 2, 0)
      rim.rotation.x = -Math.PI / 2
    }
    solid(group, new THREE.SphereGeometry(radius * 0.37, 18, 12), bulb, 0, sourceY, 0)
  } else {
    const haloRadius = radius * 0.87
    const halo = solid(group, new THREE.TorusGeometry(haloRadius, 0.012, 8, 40), m.brass, 0, sourceY + 0.013, 0)
    halo.rotation.x = -Math.PI / 2
    const diffuser = solid(group, new THREE.TorusGeometry(haloRadius, 0.009, 8, 40), bulb, 0, sourceY, 0)
    diffuser.rotation.x = -Math.PI / 2
    cylinder(group, m.brass, 0.007, 0.007, 0.116, 0, sourceY + 0.082, 0, 10)
    solid(group, new THREE.SphereGeometry(0.036, 16, 10), bulb, 0, sourceY + 0.022, 0)
  }
  const light = new THREE.PointLight('#ffb552', 0, 6.2, 1.45)
  light.position.set(0, sourceY - 0.06, 0)
  light.castShadow = false
  group.add(light)
  const halation = new THREE.Sprite(new THREE.SpriteMaterial({
    color: '#ffb85c', alphaMap: halationAlpha, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }))
  halation.position.set(0, sourceY + (floor || deskLamp ? 0.052 : 0), 0)
  halation.renderOrder = 3
  halation.visible = false
  halation.raycast = () => {}
  group.add(halation)

  // The decal uses the room polygon as its mask so its falloff ends at the walls.
  const uniforms = {
    center: { value: new THREE.Vector2(group.position.x, group.position.z) },
    radius: { value: floor || deskLamp ? 1.55 : 2.35 },
    strength: { value: 0 },
    color: { value: new THREE.Color('#f7a83c') },
  }
  const poolMaterial = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.NormalBlending,
    vertexShader: `
      varying vec2 floorPoint;
      void main() {
        floorPoint = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec2 center;
      uniform float radius;
      uniform float strength;
      uniform vec3 color;
      varying vec2 floorPoint;
      void main() {
        float falloff = 1.0 - smoothstep(0.0, radius, distance(floorPoint, center));
        gl_FragColor = vec4(color, falloff * falloff * strength * 0.34);
        #include <colorspace_fragment>
      }
    `,
  })
  const pool = new THREE.Mesh(floorGeometry(plan, room.polygon), poolMaterial)
  pool.position.y = 0.005
  pool.raycast = () => {}
  return { light, bulb, shade, halation, pool, uniforms, strength: 0, color: new THREE.Color('#ffb85c') }
}

function curtain(group: THREE.Group, w: number, d: number, m: Materials) {
  box(group, m.brass, w, 0.028, Math.min(d, 0.085), 0, 1.47, 0, 0.01)
  const cloth = m.cream.clone()
  cloth.side = THREE.DoubleSide
  const panels = [-1, 1].map((side) => {
    const positions: number[] = []
    const uv: number[] = []
    const indices: number[] = []
    const cols = 48
    const rows = 10
    for (let j = 0; j <= rows; j++) {
      const t = j / rows
      for (let i = 0; i <= cols; i++) {
        const u = i / cols
        const pleat = Math.cos(u * Math.PI * 12)
        positions.push(side * (1 - u), 1.45 - t * 1.28 + t * (0.017 * pleat + 0.015 * u),
          pleat * (0.018 + t * 0.017) * Math.min(1, d / 0.16) + 0.008 * Math.sin((u + t) * 6))
        uv.push(u * w * 0.65, 1.8 * (1 - t))
        if (i < cols && j < rows) {
          const a = j * (cols + 1) + i
          indices.push(a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1)
        }
      }
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    geometry.setIndex(indices)
    geometry.computeVertexNormals()
    return solid(group, geometry, cloth, side * w / 2, 0, 0)
  })
  return { panels, width: w, openness: -1 }
}

function appliance(group: THREE.Group, w: number, d: number, m: Materials) {
  const r = Math.min(w, d) * 0.48
  const height = THREE.MathUtils.clamp(r * 2.7, 0.29, 0.84)
  const housing = new THREE.Group()
  housing.scale.set(w / (r * 2 / 0.96), 1, d / (r * 2 / 0.96))
  group.add(housing)
  const profile = [
    [0, 0.018], [r * 0.76, 0.018], [r * 0.93, 0.038], [r, 0.075], [r, height - 0.035],
    [r * 0.96, height - 0.012], [r * 0.85, height], [0, height],
  ].map(([x, y]) => new THREE.Vector2(x, y))
  solid(housing, new THREE.LatheGeometry(profile, 36), m.white, 0, 0, 0)
  cylinder(housing, m.graphite, r * 0.72, r * 0.72, 0.009, 0, height, 0, 32)
  for (let slot = -3; slot <= 3; slot++) {
    const z = slot * r * 0.18
    const length = 2 * Math.sqrt((r * 0.72) ** 2 - z ** 2)
    box(housing, m.silver, length, 0.007, r * 0.075, 0, height + 0.006, z, 0.002)
  }
  const led = new THREE.MeshStandardMaterial({ color: '#a5bcb8', emissive: '#72bfae', emissiveIntensity: 0 })
  solid(housing, new THREE.TorusGeometry(r * 0.98, 0.005, 8, 40), led, 0, height - 0.033, 0).rotation.x = -Math.PI / 2
  return led
}

function vacuum(group: THREE.Group, w: number, d: number, m: Materials) {
  const r = Math.min(w, d) * 0.5
  const chassis = new THREE.Group()
  chassis.scale.set(w / (2 * r), 1, d / (2 * r))
  group.add(chassis)
  cylinder(chassis, m.graphite, r * 0.98, r * 0.93, 0.044, 0, 0.034, 0, 40)
  cylinder(chassis, m.white, r * 0.97, r, 0.052, 0, 0.076, 0, 40)
  cylinder(chassis, m.silver, r * 0.35, r * 0.36, 0.029, -r * 0.17, 0.115, 0, 32)
  cylinder(chassis, m.white, r * 0.29, r * 0.31, 0.008, -r * 0.17, 0.131, 0, 28)
  const led = new THREE.MeshStandardMaterial({ color: '#8da694', emissive: '#8da694', emissiveIntensity: 0.38 })
  solid(chassis, new THREE.TorusGeometry(r * 0.925, 0.0038, 8, 40), led, 0, 0.101, 0).rotation.x = -Math.PI / 2
  box(chassis, m.graphite, r * 0.19, 0.006, r * 0.10, r * 0.55, 0.101, 0, 0.002)
  return led
}

function dock(group: THREE.Group, w: number, d: number, m: Materials) {
  box(group, m.stone, w, 0.052, d, 0, 0.026, 0, 0.026)
  box(group, m.white, w * 0.16, 0.17, d * 0.91, -w * 0.41, 0.11, 0, 0.030)
  for (const z of [-0.19, 0.19]) {
    box(group, m.brass, w * 0.23, 0.005, d * 0.13, 0, 0.054, z * d, 0.003)
  }
}

function plant(group: THREE.Group, m: Materials) {
  cylinder(group, m.terracotta, 0.132, 0.096, 0.235, 0, 0.12, 0, 24)
  cylinder(group, m.terracotta, 0.139, 0.137, 0.031, 0, 0.222, 0, 24)
  cylinder(group, m.soil, 0.121, 0.121, 0.005, 0, 0.24, 0)
  const leaves = ['#527451', '#68865b', '#809a65', '#476a4e'].map((color) =>
    new THREE.MeshStandardMaterial({ color, roughness: 0.84, side: THREE.DoubleSide }))
  const veins = new THREE.MeshStandardMaterial({ color: '#9daa71', roughness: 0.89 })
  const stemMat = new THREE.MeshStandardMaterial({ color: '#788451', roughness: 0.9 })
  for (let i = 0; i < 14; i++) {
    const angle = i * 2.39996
    const offset = 0.034 + (i % 4) * 0.019
    const height = 0.39 + (i % 6) * 0.033
    const root = new THREE.Vector3(0, 0.234, 0)
    const end = new THREE.Vector3(Math.cos(angle) * offset, height, Math.sin(angle) * offset)
    const vector = end.clone().sub(root)
    const mid = root.clone().lerp(end, 0.5)
    const stem = cylinder(group, stemMat, 0.0035, 0.006, vector.length(), mid.x, mid.y, mid.z, 7)
    stem.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vector.normalize())
    const leaflet = new THREE.Group()
    leaflet.position.copy(end)
    leaflet.rotation.y = -angle
    group.add(leaflet)
    const length = 0.114 + (i % 4) * 0.016
    const positions = [0, 0, 0, length * 0.43, 0.023, 0.044, length * 0.52, 0.036, 0,
      length * 0.43, 0.016, -0.044, length, 0.003 + (i % 3) * 0.026, 0]
    const mesh = new THREE.BufferGeometry()
    mesh.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    mesh.setIndex([0, 1, 2, 0, 2, 3, 2, 1, 4, 2, 4, 3])
    mesh.computeVertexNormals()
    solid(leaflet, mesh, leaves[i % leaves.length], 0, 0, 0)
    const vein = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0.003, 0),
      new THREE.Vector3(length * 0.52, 0.066, 0), new THREE.Vector3(length * 0.92, 0.011 + (i % 3) * 0.022, 0))
    solid(leaflet, new THREE.TubeGeometry(vein, 5, 0.0016, 4, false), veins, 0, 0, 0)
  }
}

function consoleCabinet(group: THREE.Group, w: number, d: number, tv: boolean, m: Materials) {
  const height = tv ? 0.29 : 0.57
  box(group, m.oakEdge, w * 0.91, 0.055, d * 0.82, 0, 0.034, 0, 0.012)
  box(group, m.oak, w, height, d, 0, height / 2 + 0.052, 0, 0.018)
  for (const x of [-w * 0.32, 0, w * 0.32]) {
    box(group, m.grain, w * 0.299, height * 0.83, 0.013, x, height / 2 + 0.052, -d / 2, 0.007)
    box(group, m.brass, w * 0.077, 0.009, 0.014, x, height * 0.73 + 0.052, -d / 2 - 0.009, 0.004)
  }
  if (tv) {
    box(group, m.graphite, w * 0.28, 0.014, d * 0.38, 0, height + 0.06, 0, 0.006)
    const screen = box(group, m.graphite, w * 0.73, w * 0.37, 0.026, 0, height + 0.097 + w * 0.185, 0, 0.017)
    screen.rotation.x = -0.055
    box(group, m.petrol, w * 0.66, w * 0.318, 0.004, 0, height + 0.097 + w * 0.185, -0.017, 0.002)
      .rotation.x = -0.055
  } else {
    cylinder(group, m.cream, 0.037, 0.058, 0.101, w * 0.28, height + 0.104, 0)
    box(group, m.sage, w * 0.27, 0.023, d * 0.56, -w * 0.22, height + 0.065, 0, 0.006)
  }
}

function buildStaging(group: THREE.Group, plan: FloorPlanSnapshot, m: Materials) {
  const occupied = plan.furniture.map(furnitureBounds)
  if (plan.dock) occupied.push(dockClearance(plan.dock))
  for (const opening of plan.openings) {
    const wall = plan.walls.find(({ id }) => id === opening.wallId)!
    const k = (opening.start_offset_cm + opening.end_offset_cm) / (2 * Math.hypot(
      wall.end.x_cm - wall.start.x_cm, wall.end.y_cm - wall.start.y_cm,
    ))
    const point = { x_cm: THREE.MathUtils.lerp(wall.start.x_cm, wall.end.x_cm, k),
      y_cm: THREE.MathUtils.lerp(wall.start.y_cm, wall.end.y_cm, k) }
    occupied.push(dockClearance(point))
  }
  const living = plan.rooms.find(({ name }) => name.includes('客厅'))
  const plantBox = living && findRoomLabelBounds(living, 47, 47, occupied)
  if (plantBox) {
    const g = new THREE.Group()
    g.position.copy(cmToWorld(plan, (plantBox.left + plantBox.right) / 2, (plantBox.top + plantBox.bottom) / 2))
    group.add(g)
    plant(g, m)
    contactPad(g, m, 0.39, 0.37)
    occupied.push(plantBox)
  }
  for (const room of plan.rooms) {
    const tv = room.name.includes('客厅')
    const bedroom = room.name.includes('卧')
    if (!tv && !bedroom && !room.name.includes('书')) continue
    const { left, right, top, bottom } = polygonBounds(room.polygon)
    const w = tv ? 150 : bedroom ? 96 : 86
    const d = tv ? 30 : 28
    const alongWall = tv ? left + 185 : bottom - (bedroom ? 66 : 60)
    const candidates = [alongWall, tv ? (left + right) / 2 : (top + bottom) / 2]
    for (const position of candidates) {
      const placement = { x_cm: tv ? position : left + 30, y_cm: tv ? bottom - 30 : position,
        w_cm: w + 12, h_cm: d + 12, rot_deg: tv ? 0 : 90 }
      const bounds = furnitureBounds(placement)
      const { left: x0, right: x1, top: z0, bottom: z1 } = bounds
      const corners = [[x0, z0], [x0, z1], [x1, z0], [x1, z1]]
      if (!corners.every(([x, z]) => containsPoint(room.polygon, x, z))
        || plan.walls.some(({ start, end, thickness_cm }) => {
          const margin = Math.max(thickness_cm, 14) / 2
          return segmentIntersectsBounds(start, end, { left: x0 - margin, right: x1 + margin, top: z0 - margin, bottom: z1 + margin })
        })
        || occupied.some((other) => boundsOverlap(other, bounds))) continue
      const g = new THREE.Group()
      g.position.copy(cmToWorld(plan, placement.x_cm, placement.y_cm))
      g.rotation.y = tv ? 0 : -Math.PI / 2
      group.add(g)
      consoleCabinet(g, w / 100, d / 100, tv, m)
      contactPad(g, m, w / 100 + 0.14, d / 100 + 0.16)
      occupied.push(bounds)
      break
    }
  }
}

function mountToWall(plan: FloorPlanSnapshot, item: PlacedFurniture, depth: number) {
  const position = cmToWorld(plan, item.x_cm, item.y_cm)
  const angle = THREE.MathUtils.degToRad(item.rot_deg)
  const localFront = new THREE.Vector2(-Math.sin(angle), Math.cos(angle))
  let front = 1
  let wallId: string | null = null
  let nearest = item.h_cm / 2 + 45
  for (const wall of plan.walls) {
    const axis = new THREE.Vector2(wall.end.x_cm - wall.start.x_cm, wall.end.y_cm - wall.start.y_cm)
    const length = axis.length()
    axis.divideScalar(length)
    const normal = new THREE.Vector2(-axis.y, axis.x)
    if (Math.abs(normal.dot(localFront)) < 0.985) continue
    const delta = new THREE.Vector2(item.x_cm - wall.start.x_cm, item.y_cm - wall.start.y_cm)
    const along = delta.dot(axis)
    const distance = delta.dot(normal)
    if (along < item.w_cm / 2 || along > length - item.w_cm / 2 || Math.abs(distance) >= nearest) continue
    if (plan.openings.some(({ wallId: oid, start_offset_cm, end_offset_cm }) =>
      oid === wall.id && along + item.w_cm / 2 > start_offset_cm && along - item.w_cm / 2 < end_offset_cm)) continue
    nearest = Math.abs(distance)
    wallId = wall.id
    const margin = Math.sign(distance || 1) * (Math.max(14, wall.thickness_cm) / 2 + depth * 50 + 1)
    position.copy(cmToWorld(plan, wall.start.x_cm + axis.x * along + normal.x * margin,
      wall.start.y_cm + axis.y * along + normal.y * margin))
    front = Math.sign(normal.dot(localFront) * margin)
  }
  return { position, front, wallId }
}

function isDesk(item: PlacedFurniture, room: Room) {
  return item.type_code === 'table' && (item.name.includes('书') || room.name.includes('书'))
}

function deskLampPosition(plan: FloorPlanSnapshot, item: PlacedFurniture, room: Room) {
  const position = cmToWorld(plan, item.x_cm, item.y_cm)
  const nearby = plan.furniture.filter((f) => f.roomId === item.roomId && isDesk(f, room))
    .sort((a, b) => Math.hypot(a.x_cm - item.x_cm, a.y_cm - item.y_cm) - Math.hypot(b.x_cm - item.x_cm, b.y_cm - item.y_cm))[0]
  if (!nearby) return position
  const center = cmToWorld(plan, nearby.x_cm, nearby.y_cm)
  const up = new THREE.Vector3(0, 1, 0)
  const angle = THREE.MathUtils.degToRad(nearby.rot_deg)
  const local = position.sub(center).applyAxisAngle(up, angle)
  const limit = Math.max(0, nearby.w_cm / 200 - item.w_cm / 200 * 0.85)
  local.x = THREE.MathUtils.clamp(local.x, -limit, limit)
  local.z = nearby.h_cm / 100 * 0.28
  return local.applyAxisAngle(up, -angle).add(center)
}

function damp(current: number, target: number, dt: number) {
  return Math.abs(current - target) < 0.001 ? target : THREE.MathUtils.damp(current, target, 9, dt)
}

type Fixture = {
  ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  tag: FurnitureHit
  sync?: (state: State | undefined) => void
  tick?: (elapsed: number, dt: number, wallHeights?: Map<string, number>) => boolean
}

const ROBOT_COLORS = { cleaning: '#45988e', returning: '#d4a13e', standby: '#8da694' }

export function buildFurniture(plan: FloorPlanSnapshot, textures: ProceduralPbr) {
  const group = new THREE.Group()
  group.name = 'Furniture'
  const m = makeMaterials(textures)
  const rooms = new Map(plan.rooms.map((room) => [room.id, room]))
  const fixtures: Fixture[] = []
  const ringGeometry = new THREE.RingGeometry(0.966, 1, 64).rotateX(-Math.PI / 2)
  let selectedFurnitureId: number | null = null
  let selectedDeviceId: string | null = null
  let hovered: FurnitureHit | null = null
  let pose: RobotPose | undefined

  buildStaging(group, plan, m)
  if (plan.dock) {
    const station = new THREE.Group()
    station.position.copy(cmToWorld(plan, plan.dock.x_cm, plan.dock.y_cm))
    station.rotation.y = -THREE.MathUtils.degToRad(plan.dock.rot_deg)
    group.add(station)
    dock(station, 0.5, 0.38, m)
  }

  for (const item of plan.furniture) {
    const root = new THREE.Group()
    const room = rooms.get(item.roomId)!
    const w = item.w_cm / 100
    const d = item.h_cm / 100
    const kind = item.type_code === 'robot' ? 'robot' : 'furniture'
    const tag: FurnitureHit = { kind, furnitureId: item.id, deviceId: item.deviceId, name: item.name, typeCode: item.type_code }
    root.name = item.name
    root.userData = tag
    root.position.copy(cmToWorld(plan, item.x_cm, item.y_cm))
    root.rotation.y = -THREE.MathUtils.degToRad(item.rot_deg)
    group.add(root)

    const ring = new THREE.Mesh(ringGeometry,
      new THREE.MeshBasicMaterial({ color: '#2c646b', transparent: true, depthWrite: false }))
    ring.position.y = 0.014
    ring.scale.set(w * 0.55 + 0.045, 1, d * 0.55 + 0.045)
    ring.raycast = () => {}
    ring.visible = false
    root.add(ring)
    const fixture: Fixture = { ring, tag }
    fixtures.push(fixture)

    switch (item.type_code) {
      case 'sofa':
        contactPad(root, m, w + 0.21, d + 0.20)
        sofa(root, w, d, m)
        break
      case 'bed':
        contactPad(root, m, w * 0.83, d + 0.20)
        bed(root, w, d, m)
        break
      case 'table':
        contactPad(root, m, w + 0.14, d + 0.14)
        if (isDesk(item, room)) {
          desk(root, w, d, m)
        } else {
          coffeeTable(root, w, d, m)
        }
        break
      case 'ac': {
        const { position, front } = mountToWall(plan, item, Math.min(d, 0.29))
        root.position.copy(position)
        const ac = airConditioner(root, w, d, m, front)
        let power = 0
        fixture.sync = (state) => {
          power = state?.power === true ? 1 : 0
          ac.color.set(AC_COLORS[String(state?.mode)] ?? AC_COLORS.cool)
          ac.led.emissive.copy(ac.color)
          for (const ribbon of ac.ribbons) ribbon.uniforms.color.value.copy(ac.color)
        }
        fixture.tick = (elapsed, dt) => {
          ac.power = damp(ac.power, power, dt)
          ac.led.emissiveIntensity = ac.power * 0.95
          for (const { mesh, uniforms } of ac.ribbons) {
            mesh.visible = ac.power > 0.001
            uniforms.strength.value = ac.power
            uniforms.time.value = elapsed
          }
          return false
        }
        break
      }
      case 'lamp': {
        if (item.name.includes('台灯')) root.position.copy(deskLampPosition(plan, item, room))
        const radius = Math.min(w, d) * 0.47
        const source = lamp(root, item, plan, room, radius, m, textures.halation())
        group.add(source.pool)
        let strength = 0
        const targetColor = new THREE.Color('#ffb85c')
        fixture.sync = (state) => {
          strength = state?.power === true ? Number(state.brightness) / 100 : 0
          if (state) targetColor.setHex(kelvinToHex(Number(state.color_temp)))
        }
        fixture.tick = (_elapsed, dt) => {
          source.strength = damp(source.strength, strength, dt)
          source.color.lerp(targetColor, 1 - Math.exp(-8 * dt))
          source.light.intensity = source.strength * 7.2
          source.light.color.copy(source.color)
          source.bulb.emissive.copy(source.color)
          source.bulb.emissiveIntensity = source.strength * 1.15
          if (source.shade) {
            source.shade.emissive.copy(source.color)
            source.shade.emissiveIntensity = source.strength * 0.48
          }
          source.pool.visible = source.strength > 0.001
          source.uniforms.strength.value = source.strength
          source.uniforms.color.value.copy(source.color)
          source.halation.visible = source.pool.visible
          source.halation.material.color.copy(source.color)
          source.halation.material.opacity = 0.185 * source.strength
          const haloSize = radius * (2.5 + 2.35 * source.strength)
          source.halation.scale.set(haloSize, haloSize, 1)
          return false
        }
        break
      }
      case 'curtain': {
        const mounted = mountToWall(plan, item, d)
        root.position.copy(mounted.position)
        const drapeGroup = new THREE.Group()
        root.add(drapeGroup)
        const drape = curtain(drapeGroup, w, d, m)
        let target = 0
        fixture.sync = (state) => { target = state ? Number(state.open_percent) / 100 : 0 }
        fixture.tick = (_elapsed, dt, wallHeights) => {
          let changed = false
          if (mounted.wallId && wallHeights) {
            const wallH = wallHeights.get(mounted.wallId)
            if (wallH !== undefined) {
              const targetScaleY = THREE.MathUtils.clamp((wallH - 0.04) / 1.48, 0.26, 1)
              if (Math.abs(drapeGroup.scale.y - targetScaleY) > 0.002) {
                drapeGroup.scale.y = targetScaleY
                changed = true
              }
            }
          }
          const value = drape.openness < 0 ? target : damp(drape.openness, target, dt)
          if (value !== drape.openness) {
            drape.openness = value
            for (const panel of drape.panels) {
              panel.scale.x = drape.width * THREE.MathUtils.lerp(0.502, 0.135, value)
              panel.scale.z = 1 + value * 0.46
            }
            changed = true
          }
          return changed
        }
        break
      }
      case 'robot': {
        const led = vacuum(root, w, d, m)
        if (plan.dock) {
          root.position.copy(cmToWorld(plan, plan.dock.x_cm, plan.dock.y_cm, 0.052))
          root.rotation.y = -THREE.MathUtils.degToRad(plan.dock.rot_deg)
        }
        const contact = contactPad(root, m, w + 0.16, d + 0.16)
        const parked = root.position.clone()
        const parkedAngle = root.rotation.y
        const goal = new THREE.Vector3()
        fixture.tick = (elapsed, dt) => {
          const live = pose?.robotId === item.deviceId ? pose : undefined
          const status = live?.state
          const color = status === 'cleaning' ? ROBOT_COLORS.cleaning
            : status === 'returning' || status === 'charging' ? ROBOT_COLORS.returning : ROBOT_COLORS.standby
          led.color.set(color)
          led.emissive.copy(led.color)
          led.emissiveIntensity = status === 'cleaning' ? 0.62 + 0.19 * Math.sin(elapsed * 4) : 0.43
          if (live) {
            goal.set((live.x - plan.width_cm / 2) / 100, 0, (live.y - plan.height_cm / 2) / 100)
            goal.y = plan.dock && Math.hypot(goal.x - parked.x, goal.z - parked.z) < 0.20 ? 0.052 : 0
          } else {
            goal.copy(parked)
          }
          const angle = live ? -THREE.MathUtils.degToRad(live.theta) : parkedAngle
          const delta = Math.atan2(Math.sin(angle - root.rotation.y), Math.cos(angle - root.rotation.y))
          const moving = root.position.distanceToSquared(goal) > 0.000001 || Math.abs(delta) > 0.001
          if (moving) {
            root.position.lerp(goal, 1 - Math.exp(-11 * dt))
            root.rotation.y += delta * (1 - Math.exp(-12 * dt))
          } else {
            root.position.copy(goal)
            root.rotation.y = angle
          }
          ring.position.y = 0.014 - root.position.y
          contact.position.y = 0.0025 - root.position.y
          return moving
        }
        break
      }
      case 'dock':
        dock(root, w, d, m)
        break
      default: {
        const led = appliance(root, w, d, m)
        let target = 0
        fixture.sync = (state) => { target = state?.power === true ? 0.82 : 0 }
        fixture.tick = (_elapsed, dt) => {
          led.emissiveIntensity = damp(led.emissiveIntensity, target, dt)
          return false
        }
        led.emissiveIntensity = 0
      }
    }
  }

  function updateRings() {
    for (const { tag, ring } of fixtures) {
      const selected = tag.furnitureId === selectedFurnitureId || (tag.deviceId !== null && tag.deviceId === selectedDeviceId)
      ring.visible = selected || tag === hovered
      ring.material.opacity = selected ? 0.78 : 0.41
    }
  }

  return {
    group,
    syncDeviceVisuals(devices: Record<string, DeviceProjection>, furnitureId: number | null, deviceId: string | null) {
      selectedFurnitureId = furnitureId
      selectedDeviceId = deviceId
      for (const { sync, tag } of fixtures) sync?.(tag.deviceId === null ? undefined : devices[tag.deviceId]?.current_state)
      updateRings()
    },
    setHovered(hit: FurnitureHit | null) {
      hovered = hit
      updateRings()
    },
    setRobotPose(nextPose: RobotPose | undefined) {
      pose = nextPose
    },
    animateEffects(elapsed: number, dt: number, wallHeights?: Map<string, number>) {
      let shadowsChanged = false
      for (const { tick } of fixtures) {
        if (tick?.(elapsed, dt, wallHeights)) shadowsChanged = true
      }
      return shadowsChanged
    },
  }
}
