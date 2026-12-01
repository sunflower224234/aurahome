import * as THREE from 'three'
import type { FloorTextureKey } from './sceneHelpers'

const SIZE = 512
const TAU = 2 * Math.PI
const clamp = (value: number) => THREE.MathUtils.clamp(value, 0, 1)
const { lerp, smoothstep } = THREE.MathUtils

function canvasLayer(size = SIZE) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  return { canvas, ctx: canvas.getContext('2d')! }
}

function textureFor(canvas: HTMLCanvasElement, srgb = false, tiled = true) {
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  if (tiled) map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.anisotropy = 8
  return map
}

function hash(x: number, y: number, seed: number) {
  let n = Math.imul(x + seed * 31, 0x27d4eb2d) ^ Math.imul(y + seed * 17, 0x165667b1)
  n = Math.imul(n ^ (n >>> 15), 0x85ebca6b)
  return ((n ^ (n >>> 13)) >>> 0) / 0xffffffff
}

// The lattice wraps at each period, including the derivatives on tile boundaries.
function noise(u: number, v: number, columns: number, rows: number, seed: number) {
  const x = u * columns
  const y = v * rows
  const i = Math.floor(x)
  const j = Math.floor(y)
  const fx = x - i
  const fy = y - j
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const x0 = (i % columns + columns) % columns
  const y0 = (j % rows + rows) % rows
  const x1 = (x0 + 1) % columns
  const y1 = (y0 + 1) % rows
  return lerp(lerp(hash(x0, y0, seed), hash(x1, y0, seed), sx),
    lerp(hash(x0, y1, seed), hash(x1, y1, seed), sx), sy)
}

function gray(data: Uint8ClampedArray, i: number, value: number) {
  data[i] = data[i + 1] = data[i + 2] = 255 * clamp(value)
  data[i + 3] = 255
}

type Channels = { tone: number; roughness: number; relief: number }

function generatePbr(sample: (u: number, v: number, channels: Channels) => void) {
  const albedo = canvasLayer()
  const roughness = canvasLayer()
  const bump = canvasLayer()
  const colors = albedo.ctx.createImageData(SIZE, SIZE)
  const rough = roughness.ctx.createImageData(SIZE, SIZE)
  const height = bump.ctx.createImageData(SIZE, SIZE)
  const channels = { tone: 0, roughness: 0, relief: 0 }
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = (y * SIZE + x) * 4
      sample(x / SIZE, y / SIZE, channels)
      gray(colors.data, i, channels.tone)
      gray(rough.data, i, channels.roughness)
      gray(height.data, i, channels.relief)
    }
  }
  albedo.ctx.putImageData(colors, 0, 0)
  roughness.ctx.putImageData(rough, 0, 0)
  bump.ctx.putImageData(height, 0, 0)
  return {
    map: textureFor(albedo.canvas, true),
    roughnessMap: textureFor(roughness.canvas),
    bumpMap: textureFor(bump.canvas),
  }
}

export function createWoodPbr() {
  return generatePbr((u, v, pixel) => {
    const warp = v + (noise(u, v, 4, 7, 6) - 0.5) * 0.075
      + Math.sin(TAU * u) * 0.016
    const rings = 0.5 + 0.5 * Math.sin(TAU * (warp * 20 + noise(u, v, 5, 16, 1) * 1.6))
    const fibers = noise(u, warp, 7, 205, 5)
    const figuring = noise(u, warp, 3, 19, 9)
    const pores = smoothstep(noise(u, warp, 45, 172, 12), 0.72, 0.94) * smoothstep(fibers, 0.30, 0.76)
    pixel.tone = 0.98 - 0.126 * rings ** 5 - 0.092 * fibers - 0.068 * figuring - 0.235 * pores
    pixel.roughness = lerp(lerp(0.36, 0.58, clamp(0.48 * fibers + 0.52 * rings)), 0.86, pores)
    pixel.relief = 0.49 + rings * 0.14 + fibers * 0.13 - pores * 0.37
  })
}

export function createFabricPbr() {
  return generatePbr((u, v, pixel) => {
    const crossX = 72 * u
    const crossY = 80 * v
    const warp = Math.sin(Math.PI * (crossX - Math.floor(crossX))) ** 1.4
    const weft = Math.sin(Math.PI * (crossY - Math.floor(crossY))) ** 1.4
    const over = (Math.floor(crossX) + Math.floor(crossY)) % 2
    const fiber = over ? 0.67 * warp + 0.33 * weft : 0.30 * warp + 0.70 * weft
    const slub = noise(u, v, 46, 39, 4)
    const fuzz = noise(u, v, 217, 193, 18)
    const yarn = clamp(0.72 * fiber + 0.18 * slub + 0.10 * fuzz)
    pixel.tone = 0.82 + 0.135 * yarn + 0.034 * slub
    pixel.roughness = lerp(0.98, 0.84, yarn)
    pixel.relief = 0.28 + 0.47 * yarn + 0.14 * fuzz
  })
}

export function createPlasterPbr() {
  return generatePbr((u, v, pixel) => {
    const lime = noise(u, v, 7, 7, 2)
    const trowel = noise(u, v, 31, 24, 19)
    const particles = noise(u, v, 141, 137, 3)
    const grain = noise(u, v, 231, 211, 8)
    const mineral = clamp(0.38 * lime + 0.20 * trowel + 0.32 * particles + 0.10 * grain)
    pixel.tone = 0.86 + 0.13 * mineral
    pixel.roughness = lerp(0.82, 0.96, mineral)
    pixel.relief = 0.22 + 0.38 * particles + 0.24 * grain + 0.16 * trowel
  })
}

export function createBrushedMetalPbr() {
  const { canvas: roughCanvas, ctx: roughCtx } = canvasLayer()
  const { canvas: bumpCanvas, ctx: bumpCtx } = canvasLayer()
  const rough = roughCtx.createImageData(SIZE, SIZE)
  const bump = bumpCtx.createImageData(SIZE, SIZE)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE
      const v = y / SIZE
      const fine = noise(u, v, 4, 245, 13)
      const brush = noise(u, v, 12, 123, 7)
      const i = (y * SIZE + x) * 4
      gray(rough.data, i, lerp(0.18, 0.38, 0.69 * fine + 0.31 * brush))
      gray(bump.data, i, 0.23 + 0.53 * fine + 0.16 * brush)
    }
  }
  roughCtx.putImageData(rough, 0, 0)
  bumpCtx.putImageData(bump, 0, 0)
  return { roughnessMap: textureFor(roughCanvas), bumpMap: textureFor(bumpCanvas) }
}

export function deriveFloorRoughness(texture: THREE.Texture, key: FloorTextureKey) {
  const { canvas, ctx } = canvasLayer()
  ctx.drawImage(texture.image as CanvasImageSource, 0, 0, SIZE, SIZE)
  const image = ctx.getImageData(0, 0, SIZE, SIZE)
  const luminance = new Float32Array(SIZE * SIZE)
  for (let i = 0; i < luminance.length; i++) {
    const offset = i * 4
    luminance[i] = (0.2126 * image.data[offset] + 0.7152 * image.data[offset + 1] + 0.0722 * image.data[offset + 2]) / 255
  }
  const luma = (x: number, y: number) => luminance[((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)]
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const tone = luma(x, y)
      const local = (luma(x - 5, y) + luma(x + 5, y) + luma(x, y - 5) + luma(x, y + 5)) / 4
      const seam = Math.max(smoothstep(local - tone, 0.023, 0.105), 1 - smoothstep(tone, 0.25, 0.45))
      const value = key === 'floor_carpet' ? lerp(0.90, 0.98, 1 - tone)
        : lerp(lerp(0.52, 0.34, smoothstep(tone, 0.40, 0.82)), 0.94, seam)
      gray(image.data, (y * SIZE + x) * 4, value)
    }
  }
  ctx.putImageData(image, 0, 0)
  const map = textureFor(canvas)
  map.repeat.copy(texture.repeat)
  map.offset.copy(texture.offset)
  map.rotation = texture.rotation
  return map
}

function createContactAlpha() {
  const size = 128
  const { canvas, ctx } = canvasLayer(size)
  const image = ctx.createImageData(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = Math.abs(2 * (x + 0.5) / size - 1)
      const v = Math.abs(2 * (y + 0.5) / size - 1)
      const radius = Math.hypot(Math.max(0, u - 0.47), Math.max(0, v - 0.41))
      gray(image.data, (y * size + x) * 4, (1 - smoothstep(radius, 0.03, 0.51)) ** 1.65)
    }
  }
  ctx.putImageData(image, 0, 0)
  return textureFor(canvas, false, false)
}

function createHalationAlpha() {
  const { canvas, ctx } = canvasLayer(128)
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  gradient.addColorStop(0, '#ffffff')
  gradient.addColorStop(0.20, '#c6c6c6')
  gradient.addColorStop(0.48, '#4a4a4a')
  gradient.addColorStop(1, '#000000')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 128, 128)
  return textureFor(canvas, false, false)
}

export function createProceduralPbr() {
  let wood: ReturnType<typeof createWoodPbr> | undefined
  let fabric: ReturnType<typeof createFabricPbr> | undefined
  let plaster: ReturnType<typeof createPlasterPbr> | undefined
  let metal: ReturnType<typeof createBrushedMetalPbr> | undefined
  let contact: THREE.CanvasTexture | undefined
  let halation: THREE.CanvasTexture | undefined
  return {
    wood: () => wood ??= createWoodPbr(),
    fabric: () => fabric ??= createFabricPbr(),
    plaster: () => plaster ??= createPlasterPbr(),
    metal: () => metal ??= createBrushedMetalPbr(),
    contact: () => contact ??= createContactAlpha(),
    halation: () => halation ??= createHalationAlpha(),
  }
}

export type ProceduralPbr = ReturnType<typeof createProceduralPbr>
