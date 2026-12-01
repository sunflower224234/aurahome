import type { RuleItem } from '../types/smarthome'

export const SCENE_NAMES = { home: '回家模式', away: '离家模式', sleep: '睡眠模式' } as const
export type SceneKey = keyof typeof SCENE_NAMES

export function sceneKeyFor(scene: RuleItem): SceneKey | null {
  return (Object.keys(SCENE_NAMES) as SceneKey[]).find((key) => SCENE_NAMES[key] === scene.name) ?? null
}
