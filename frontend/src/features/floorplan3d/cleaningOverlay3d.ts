import * as THREE from 'three'
import type { FloorPlanSnapshot, RobotPlanResponse } from '../../types/smarthome'
import { cmToWorld, disposeScene } from './sceneHelpers'

type Coordinates = [number, number][]

export function roundedTile() {
  const r = 0.19
  const s = 0.5
  const shape = new THREE.Shape()
  shape.moveTo(-s + r, -s)
  shape.lineTo(s - r, -s)
  shape.quadraticCurveTo(s, -s, s, -s + r)
  shape.lineTo(s, s - r)
  shape.quadraticCurveTo(s, s, s - r, s)
  shape.lineTo(-s + r, s)
  shape.quadraticCurveTo(-s, s, -s, s - r)
  shape.lineTo(-s, -s + r)
  shape.quadraticCurveTo(-s, -s, -s + r, -s)
  return new THREE.ShapeGeometry(shape, 4).rotateX(-Math.PI / 2)
}

function smoothTrace(plan: FloorPlanSnapshot, trace: Coordinates) {
  const points = trace.filter(([x, z], index) => index === 0 || x !== trace[index - 1][0] || z !== trace[index - 1][1])
    .map(([x, z]) => cmToWorld(plan, x, z, 0.028))
  if (points.length < 3) return points
  const rounded = [points[0]]
  for (let i = 1; i < points.length - 1; i++) {
    const [prev, p, next] = [points[i - 1], points[i], points[i + 1]]
    const incoming = prev.clone().sub(p)
    const outgoing = next.clone().sub(p)
    // Keep the trace on the original cell centers except at rounded turns.
    if (incoming.clone().normalize().dot(outgoing.clone().normalize()) < -0.985) {
      rounded.push(p)
      continue
    }
    const radius = Math.min(0.095, incoming.length() * 0.25, outgoing.length() * 0.25)
    const a = p.clone().add(incoming.setLength(radius))
    const b = p.clone().add(outgoing.setLength(radius))
    const corner = new THREE.QuadraticBezierCurve3(a, p, b)
    for (let j = 0; j <= 4; j++) rounded.push(corner.getPoint(j / 4))
  }
  rounded.push(points[points.length - 1])
  return rounded
}

function ribbonGeometry(capacity: number) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * 9), 3).setUsage(THREE.DynamicDrawUsage))
  const alpha = new Float32Array(capacity * 3)
  const indices = new Uint32Array((capacity - 1) * 12)
  for (let i = 0; i < capacity; i++) {
    alpha[i * 3 + 1] = 1
    if (i === capacity - 1) continue
    const a = i * 3
    indices.set([a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5], i * 12)
  }
  geometry.setAttribute('edge', new THREE.BufferAttribute(alpha, 1))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.setDrawRange(0, 0)
  return geometry
}

export function buildCleaningOverlay(plan: FloorPlanSnapshot) {
  const group = new THREE.Group()
  group.name = 'Cleaning overlay'
  const cell = plan.robot_grid_cm || 40
  const capacity = Math.ceil(plan.width_cm / cell) * Math.ceil(plan.height_cm / cell)
  const tiles = new THREE.InstancedMesh(roundedTile(), new THREE.MeshBasicMaterial({
    color: '#5cb99e', opacity: 0.24, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }), capacity)
  tiles.count = 0
  tiles.frustumCulled = false
  tiles.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  group.add(tiles)

  const dustMaterial = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { elapsed: { value: 0 }, color: { value: new THREE.Color('#e7cfa3') } },
    vertexShader: `
      uniform float elapsed;
      varying vec2 puffUV;
      void main() {
        puffUV = uv;
        vec3 anchor = instanceMatrix[3].xyz;
        float phase = anchor.x * 13.0 + anchor.z * 17.0;
        anchor.y += 0.009 * sin(elapsed * 1.9 + phase);
        vec4 center = modelViewMatrix * vec4(anchor, 1.0);
        center.xy += position.xy * instanceMatrix[0].x;
        gl_Position = projectionMatrix * center;
      }
    `,
    fragmentShader: `
      uniform vec3 color;
      varying vec2 puffUV;
      void main() {
        float edge = 1.0 - smoothstep(0.16, 0.5, length(puffUV - 0.5));
        gl_FragColor = vec4(mix(color, vec3(1.0, 0.91, 0.71), edge * 0.47), edge * 0.78);
        #include <colorspace_fragment>
      }
    `,
  })
  const dustGeometry = new THREE.PlaneGeometry(1, 1)
  let dustCapacity = capacity * 3
  const createDust = () => {
    const mesh = new THREE.InstancedMesh(dustGeometry, dustMaterial, dustCapacity)
    mesh.count = 0
    mesh.frustumCulled = false
    mesh.raycast = () => {}
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    group.add(mesh)
    return mesh
  }
  let dust = createDust()

  const planned = new THREE.Group()
  group.add(planned)
  let ribbonCapacity = 64
  const ribbon = new THREE.Mesh(ribbonGeometry(ribbonCapacity), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { color: { value: new THREE.Color('#348d82') } },
    vertexShader: `
      attribute float edge;
      varying float center;
      void main() {
        center = edge;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 color;
      varying float center;
      void main() {
        gl_FragColor = vec4(mix(color, vec3(0.32, 0.75, 0.62), pow(center, 7.0)), 0.79 * smoothstep(0.0, 0.86, center));
        #include <colorspace_fragment>
      }
    `,
  }))
  ribbon.frustumCulled = false
  ribbon.renderOrder = 2
  group.add(ribbon)

  const tile = new THREE.Matrix4()
  let currentCleaned: Coordinates | undefined
  let currentTrace: Coordinates | undefined
  let currentRoute: RobotPlanResponse | null = null
  let reachable: Coordinates = []
  return {
    group,
    animate(elapsed: number) {
      if (group.visible && dust.count) dustMaterial.uniforms.elapsed.value = elapsed
    },
    sync(show: boolean, cleaned: Coordinates | undefined, trace: Coordinates | undefined, route: RobotPlanResponse | null) {
      group.visible = show
      if (!show) return
      const dustChanged = route !== currentRoute || cleaned !== currentCleaned
      if (cleaned !== currentCleaned) {
        currentCleaned = cleaned
        tiles.count = cleaned?.length ?? 0
        cleaned?.forEach(([row, col], index) => {
          const width = Math.min(cell, plan.width_cm - col * cell)
          const depth = Math.min(cell, plan.height_cm - row * cell)
          const position = cmToWorld(plan, col * cell + width / 2, row * cell + depth / 2, 0.008)
          tile.makeScale(Math.max(0, width - 0.75) / 100, 1, Math.max(0, depth - 0.75) / 100)
          tile.setPosition(position)
          tiles.setMatrixAt(index, tile)
        })
        tiles.instanceMatrix.needsUpdate = true
      }
      if (route !== currentRoute) {
        currentRoute = route
        // The coverage path already accounts for connectivity and the requested target room.
        reachable = route ? [...new Map(route.coveragePath.map((cell) => [cell.join(','), cell])).values()] : []
        disposeScene(planned)
        planned.clear()
        if (route) {
          for (const [index, path] of [route.coveragePath, route.returnPath].entries()) {
            if (path.length < 2) continue
            const points = path.map(([row, col]) => cmToWorld(plan, (col + 0.5) * route.grid.cellSizeCm,
              (row + 0.5) * route.grid.cellSizeCm, 0.018))
            const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineDashedMaterial({
              color: '#2c646b', transparent: true, opacity: index === 0 ? 0.36 : 0.52, depthWrite: false,
              dashSize: index === 0 ? 0.078 : 0.044, gapSize: 0.054,
            }))
            line.computeLineDistances()
            planned.add(line)
          }
        }
      }
      if (dustChanged) {
        if (reachable.length * 3 > dustCapacity) {
          dust.removeFromParent()
          dust.dispose()
          dustCapacity = reachable.length * 3
          dust = createDust()
        }
        const cleanedKeys = new Set(cleaned?.map((cell) => cell.join(',')))
        let count = 0
        for (const [row, col] of reachable) {
          if (cleanedKeys.has(`${row},${col}`)) continue
          const size = route!.grid.cellSizeCm
          const seed = row * 13 + col * 7
          const puffs = 2 + seed % 2
          for (let i = 0; i < puffs; i++) {
            const angle = seed + i * 2.39996
            const x = (col + 0.5 + Math.cos(angle) * 0.22) * size
            const z = (row + 0.5 + Math.sin(angle) * 0.22) * size
            const radius = 0.021 + (seed + i) % 5 * 0.003
            tile.makeScale(radius, radius, radius)
            tile.setPosition(cmToWorld(plan, x, z, 0.035 + i * 0.013))
            dust.setMatrixAt(count++, tile)
          }
        }
        dust.count = count
        dust.instanceMatrix.needsUpdate = true
      }
      if (trace !== currentTrace) {
        currentTrace = trace
        const points = smoothTrace(plan, trace ?? [])
        if (points.length > ribbonCapacity) {
          ribbonCapacity = 2 ** Math.ceil(Math.log2(points.length))
          ribbon.geometry.dispose()
          ribbon.geometry = ribbonGeometry(ribbonCapacity)
        }
        const positions = ribbon.geometry.attributes.position
        if (points.length > 1) {
          points.forEach((p, i) => {
            const prev = points[Math.max(i - 1, 0)]
            const next = points[Math.min(i + 1, points.length - 1)]
            let dx = next.x - prev.x
            let dz = next.z - prev.z
            if (Math.hypot(dx, dz) < 0.00001) {
              dx = next.x - p.x
              dz = next.z - p.z
            }
            const half = 0.022 / Math.hypot(dx, dz)
            positions.setXYZ(i * 3, p.x - dz * half, p.y, p.z + dx * half)
            positions.setXYZ(i * 3 + 1, p.x, p.y, p.z)
            positions.setXYZ(i * 3 + 2, p.x + dz * half, p.y, p.z - dx * half)
          })
          positions.needsUpdate = true
        }
        ribbon.geometry.setDrawRange(0, 12 * Math.max(0, points.length - 1))
      }
    },
  }
}
