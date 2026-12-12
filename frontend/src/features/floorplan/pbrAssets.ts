export type FloorTextureKey = 'floor_oak' | 'floor_carpet' | 'floor_tile'

export function roomFloorAssetKey(roomName: string, index: number): FloorTextureKey {
  if (roomName.includes('客') || roomName.includes('厅')) return 'floor_oak'
  if (roomName.includes('卧') || roomName.includes('床')) return 'floor_carpet'
  if (roomName.includes('书') || roomName.includes('厨') || roomName.includes('卫')) return 'floor_tile'
  const list: FloorTextureKey[] = ['floor_oak', 'floor_carpet', 'floor_tile']
  return list[index % list.length]
}
