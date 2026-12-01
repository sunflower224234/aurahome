import { useEffect, useState } from 'react'

export type PbrAssetKey =
  | 'floor_oak'
  | 'floor_carpet'
  | 'floor_tile'
  | 'bed'
  | 'sofa'
  | 'coffee_table'
  | 'study_desk'
  | 'ac'
  | 'robot'
  | 'plant'
  | 'lamp'
  | 'console'

const ASSET_KEYS: PbrAssetKey[] = [
  'floor_oak',
  'floor_carpet',
  'floor_tile',
  'bed',
  'sofa',
  'coffee_table',
  'study_desk',
  'ac',
  'robot',
  'plant',
  'lamp',
  'console',
]

const imageCache: Partial<Record<PbrAssetKey, HTMLImageElement>> = {}
let loadPromise: Promise<void> | null = null

function ensureLoaded(): Promise<void> {
  if (loadPromise) return loadPromise
  loadPromise = Promise.all(
    ASSET_KEYS.map(
      (key) =>
        new Promise<void>((resolve) => {
          const img = new window.Image()
          img.decoding = 'async'
          img.onload = () => {
            imageCache[key] = img
            resolve()
          }
          img.onerror = () => resolve()
          img.src = `/assets/${key}.png`
        }),
    ),
  ).then(() => undefined)
  return loadPromise
}

export function usePbrAssets(): Partial<Record<PbrAssetKey, HTMLImageElement>> {
  const [, setTick] = useState(0)
  useEffect(() => {
    let active = true
    void ensureLoaded().then(() => {
      if (active) setTick((t) => t + 1)
    })
    return () => {
      active = false
    }
  }, [])
  return imageCache
}

export function roomFloorAssetKey(roomName: string, index: number): PbrAssetKey {
  if (roomName.includes('客') || roomName.includes('厅')) return 'floor_oak'
  if (roomName.includes('卧') || roomName.includes('床')) return 'floor_carpet'
  if (roomName.includes('书') || roomName.includes('厨') || roomName.includes('卫')) return 'floor_tile'
  const list: PbrAssetKey[] = ['floor_oak', 'floor_carpet', 'floor_tile']
  return list[index % list.length]
}
