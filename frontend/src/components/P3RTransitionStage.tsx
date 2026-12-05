import { useEffect, useState } from 'react'
import {
  subscribeP3RSparks,
  subscribeP3RTransition,
  type P3RSparkBurst,
  type P3RTransitionPayload,
} from '../utils/p3rMotion'
import type { TimeOfDay } from '../types/smarthome'

const SHATTER_SHARDS = [
  { id: 0, points: '610,430 740,350 695,465', tx: '-140px', ty: '-120px', rot: '-26deg', tone: 'white', delay: '0ms' },
  { id: 1, points: '740,350 860,395 760,470', tx: '150px', ty: '-115px', rot: '22deg', tone: 'accent', delay: '16ms' },
  { id: 2, points: '695,465 760,470 720,565', tx: '-35px', ty: '145px', rot: '-18deg', tone: 'crimson', delay: '24ms' },
  { id: 3, points: '520,390 610,430 570,515', tx: '-210px', ty: '40px', rot: '-34deg', tone: 'accent', delay: '12ms' },
  { id: 4, points: '860,395 940,465 820,510', tx: '215px', ty: '55px', rot: '28deg', tone: 'white', delay: '22ms' },
  { id: 5, points: '650,310 740,350 675,390', tx: '-75px', ty: '-170px', rot: '19deg', tone: 'crimson', delay: '8ms' },
  { id: 6, points: '760,470 840,545 720,565', tx: '130px', ty: '150px', rot: '31deg', tone: 'accent', delay: '30ms' },
  { id: 7, points: '570,515 695,465 640,575', tx: '-145px', ty: '135px', rot: '-29deg', tone: 'white', delay: '26ms' },
  { id: 8, points: '785,305 885,340 835,405', tx: '180px', ty: '-155px', rot: '36deg', tone: 'white', delay: '18ms' },
  { id: 9, points: '485,465 570,515 510,565', tx: '-230px', ty: '115px', rot: '-40deg', tone: 'crimson', delay: '34ms' },
] as const

const SPARK_VECTORS = [
  { tx: '-26px', ty: '-22px', rot: '-38deg', scale: 1.05, tone: 'white' },
  { tx: '28px', ty: '-18px', rot: '42deg', scale: 0.9, tone: 'crimson' },
  { tx: '22px', ty: '24px', rot: '24deg', scale: 1.0, tone: 'accent' },
  { tx: '-24px', ty: '20px', rot: '-52deg', scale: 0.85, tone: 'accent' },
  { tx: '4px', ty: '-32px', rot: '12deg', scale: 0.8, tone: 'white' },
] as const

interface Props {
  timeOfDay: TimeOfDay
}

export function P3RTransitionStage({ timeOfDay }: Props) {
  const [transition, setTransition] = useState<P3RTransitionPayload | null>(null)
  const [sparks, setSparks] = useState<P3RSparkBurst[]>([])

  useEffect(() => {
    let timer = 0
    return subscribeP3RTransition((payload) => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      window.clearTimeout(timer)
      setTransition(payload)
      const duration = payload.kind === 'slash-ribbon' ? 360 : 520
      timer = window.setTimeout(() => {
        setTransition((current) => (current?.id === payload.id ? null : current))
      }, duration)
    })
  }, [])

  useEffect(() => {
    const timers = new Map<number, number>()
    const unsubscribe = subscribeP3RSparks((burst) => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      setSparks((prev) => [...prev.slice(-4), burst])
      const id = window.setTimeout(() => {
        setSparks((prev) => prev.filter((item) => item.id !== burst.id))
        timers.delete(burst.id)
      }, 360)
      timers.set(burst.id, id)
    })
    return () => {
      unsubscribe()
      for (const id of timers.values()) window.clearTimeout(id)
    }
  }, [])

  return (
    <div className="p3-fx-root" data-time={timeOfDay} aria-hidden="true">
      {transition && transition.kind === 'arc-wipe' && (
        <div key={transition.id} className="p3-fx-curtain p3-fx-arc">
          <svg className="p3-fx-arc-svg" viewBox="0 0 1440 900" preserveAspectRatio="none">
            <circle className="p3-arc-ring p3-arc-ring-accent" cx="1280" cy="140" r="140" />
            <circle className="p3-arc-ring p3-arc-ring-white" cx="1280" cy="140" r="126" />
            <circle className="p3-arc-ring p3-arc-ring-crimson" cx="1280" cy="140" r="118" />
          </svg>
          <div className="p3-fx-banner">
            {transition.code && <span className="p3-fx-code">{transition.code}</span>}
            <div className="p3-fx-banner-ribbon">
              <strong>{transition.title}</strong>
              {transition.subtitle && <em>{transition.subtitle}</em>}
            </div>
          </div>
        </div>
      )}

      {transition && transition.kind === 'glass-shatter' && (
        <div key={transition.id} className="p3-fx-curtain p3-fx-shatter">
          <svg className="p3-fx-shatter-svg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
            {SHATTER_SHARDS.map((shard) => (
              <polygon
                key={shard.id}
                points={shard.points}
                className={`p3-shatter-piece p3-shatter-${shard.tone}`}
                style={{
                  '--sh-x': shard.tx,
                  '--sh-y': shard.ty,
                  '--sh-r': shard.rot,
                  animationDelay: shard.delay,
                } as React.CSSProperties}
              />
            ))}
          </svg>
          <div className="p3-fx-slash-plate">
            <span className="p3-fx-slash-crimson" />
            <div className="p3-fx-slash-text">
              <strong>{transition.title}</strong>
              {transition.subtitle && <em>{transition.subtitle}</em>}
            </div>
          </div>
        </div>
      )}

      {transition && transition.kind === 'slash-ribbon' && (
        <div key={transition.id} className="p3-fx-curtain p3-fx-ribbon">
          <div className="p3-fx-edge-slash" />
          <div className="p3-fx-edge-label">{transition.title}</div>
        </div>
      )}

      {sparks.map((burst) => (
        <span key={burst.id} className="p3-spark-origin" style={{ left: burst.x, top: burst.y }}>
          {SPARK_VECTORS.map((vec, index) => (
            <i
              key={index}
              className={`p3-spark p3-spark-${vec.tone}`}
              style={{
                '--sp-x': vec.tx,
                '--sp-y': vec.ty,
                '--sp-r': vec.rot,
                '--sp-s': vec.scale,
              } as React.CSSProperties}
            />
          ))}
        </span>
      ))}
    </div>
  )
}
