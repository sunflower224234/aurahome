import { playP3RSweep } from './sound'

export type P3RTransitionKind = 'arc-wipe' | 'glass-shatter' | 'slash-ribbon'

export interface P3RTransitionPayload {
  id: number
  kind: P3RTransitionKind
  title: string
  subtitle?: string
  code?: string
}

export interface P3RSparkBurst {
  id: number
  x: number
  y: number
}

type TransitionListener = (payload: P3RTransitionPayload) => void
type SparkListener = (burst: P3RSparkBurst) => void

let seq = 0
const transitionListeners = new Set<TransitionListener>()
const sparkListeners = new Set<SparkListener>()

export function subscribeP3RTransition(listener: TransitionListener): () => void {
  transitionListeners.add(listener)
  return () => {
    transitionListeners.delete(listener)
  }
}

export function subscribeP3RSparks(listener: SparkListener): () => void {
  sparkListeners.add(listener)
  return () => {
    sparkListeners.delete(listener)
  }
}

export function triggerP3RTransition(
  kind: P3RTransitionKind,
  title: string,
  subtitle?: string,
  code?: string,
): void {
  const payload: P3RTransitionPayload = { id: ++seq, kind, title, subtitle, code }
  playP3RSweep(kind === 'glass-shatter' ? 'shatter' : kind === 'slash-ribbon' ? 'slash' : 'arc')
  for (const listener of transitionListeners) {
    listener(payload)
  }
}

export function triggerP3RSparks(x: number, y: number): void {
  const burst: P3RSparkBurst = { id: ++seq, x, y }
  for (const listener of sparkListeners) {
    listener(burst)
  }
}
