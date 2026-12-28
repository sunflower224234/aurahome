import { useState } from 'react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { FloorPlanSnapshot as Plan } from '../../types/smarthome'
import { designWindows, type WallSpan } from './furnitureGeometry'
import { balconyInfo, length, removeCorner, reshape } from './wallGeometry'

export function WallDetails({plan,close}:{plan:Plan;close:()=>void}) {
  const [index,select] = useState(0)
  const [message,report] = useState('')
  const wall=plan.walls[index]
  if (!wall) return null
  const size=length(wall.start,wall.end)
  const balcony=balconyInfo(plan,wall)
  const doors=plan.openings.filter(o=>o.wallId===wall.id).map(o=>({start:o.start_offset_cm,end:o.end_offset_cm}))
  const spans=designWindows(wall,plan,size,doors)
  function edit(fn:()=>Plan) {
    try {
      useSmartHomeStore.getState().addPartition(fn())
      close()
    } catch(e) { report(String(e)) }
  }
  function windows(next: WallSpan[] | null) {
    edit(()=>{
      const reserved=[...doors]
      for (const ac of plan.furniture.filter(i=>i.type_code==='ac')) {
        const x=ac.x_cm-wall.start.x_cm,y=ac.y_cm-wall.start.y_cm
        const dx=wall.end.x_cm-wall.start.x_cm,dy=wall.end.y_cm-wall.start.y_cm
        const along=Math.max(0,Math.min(size,(x*dx+y*dy)/size))
        if (Math.hypot(x-dx*along/size,y-dy*along/size)<=80) reserved.push({start:along-ac.w_cm/2,end:along+ac.w_cm/2})
      }
      for (const s of next ?? []) {
        if (s.start<8 || s.end>size-8 || s.end-s.start<30 || reserved.some(r=>s.start<r.end+14-1e-6 && s.end>r.start-14+1e-6))
          throw Error('窗宽至少 30 cm，两端留 8 cm，与门窗和空调间隔 14 cm。')
        reserved.push(s)
      }
      return {...plan,walls:plan.walls.map(w=>w===wall ? {...w,windows:next}:w)}
    })
  }
  return <details className="glass-well p-3">
    <summary className="cursor-pointer">编辑窗户、墙长、拐点与阳台</summary>
    <svg className="my-2 h-40 w-full" viewBox={[-24,-24,plan.width_cm+48,plan.height_cm+48].join(' ')}>
      {plan.walls.map((w,i)=><line key={w.id} className="cursor-pointer" stroke={i===index?'var(--accent-primary)':'currentColor'}
        strokeWidth={i===index?26:18} x1={w.start.x_cm} y1={w.start.y_cm} x2={w.end.x_cm} y2={w.end.y_cm} onClick={()=>{select(i);report('')}}/>)}
      {spans.map((s,i)=><line key={'window'+i} stroke="currentColor" strokeWidth={12} pointerEvents="none"
        x1={wall.start.x_cm+(wall.end.x_cm-wall.start.x_cm)*s.start/size}
        y1={wall.start.y_cm+(wall.end.y_cm-wall.start.y_cm)*s.start/size}
        x2={wall.start.x_cm+(wall.end.x_cm-wall.start.x_cm)*s.end/size}
        y2={wall.start.y_cm+(wall.end.y_cm-wall.start.y_cm)*s.end/size}/>)}
      <circle cx={wall.start.x_cm} cy={wall.start.y_cm} r={22} fill="var(--accent-primary)" />
    </svg>
    <select className="glass-field w-full" aria-label="选择墙段" value={index} onChange={e=>{select(Number(e.target.value));report('')}}>
      {plan.walls.map((w,i)=><option key={w.id} value={i}>{w.kind==='railing'?'护栏':'墙段'} {i+1} · {Math.round(length(w.start,w.end))} cm</option>)}
    </select>
    <div className="mt-3 space-y-2" key={index}>
      {message && <p role="alert">{message}</p>}
      {balcony ? <form className="flex flex-wrap gap-2" onSubmit={e=>{
        e.preventDefault()
        edit(()=>balcony.resize(Number(new FormData(e.currentTarget).get('size'))))
      }}>
        <label>进深 cm<input name="size" required type="number" className="glass-field" min={60} defaultValue={Math.round(balcony.depth)}/></label>
        <button className="glass-btn-secondary">调整进深</button>
        <button type="button" className="glass-btn-secondary" data-tone="danger" onClick={async () => {
          const choice = await useSmartHomeStore.getState().ask({
            title: '拆除空阳台？', detail: '将一并移除阳台的模拟传感器和连接的推拉门。',
            confirm: '拆除阳台', danger: true,
          })
          if (choice === 'confirm') edit(balcony.remove)
        }}>拆除阳台</button>
      </form> : wall.kind!=='railing' && <>
        <form className="flex flex-wrap gap-2" onSubmit={e=>{
          e.preventDefault()
          const scale=Number(new FormData(e.currentTarget).get('size'))/size-1
          edit(()=>reshape(plan,[wall.end],(wall.end.x_cm-wall.start.x_cm)*scale,(wall.end.y_cm-wall.start.y_cm)*scale))
        }}>
          <label>墙长 cm<input className="glass-field w-24" name="size" type="number" min={10} required defaultValue={Math.round(size)}/></label>
          <button className="glass-btn-secondary">移动终点</button>
          <button type="button" className="glass-btn-secondary" onClick={()=>edit(()=>removeCorner(plan,wall.start))}>移除起点拐角</button>
        </form>
        <p>从圆点起算 · 窗户起点和宽度（cm）</p>
        {[...spans,null].map((s,i)=><form key={i} className="flex flex-wrap gap-2" onSubmit={e=>{
          e.preventDefault()
          const fields=new FormData(e.currentTarget)
          const start=Number(fields.get('start'))
          const next=[...spans]
          next[i]={start,end:start+Number(fields.get('width'))}
          windows(next)
        }}>
          <input name="start" aria-label="窗户起点" className="glass-field w-20" type="number" required step="any" min={8} defaultValue={s ? +s.start.toFixed(3):10}/>
          <input name="width" aria-label="窗户宽度" className="glass-field w-20" type="number" required step="any" min={30} defaultValue={s ? +(s.end-s.start).toFixed(3):90}/>
          <button className="glass-btn-secondary">{s?'修改窗户':'新增窗户'}</button>
          {s && <button type="button" className="glass-btn-secondary" onClick={()=>windows(spans.filter(v=>v!==s))}>删除</button>}
        </form>)}
        <button className="glass-btn-secondary" onClick={()=>windows(null)}>恢复自动开窗</button>
      </>}
    </div>
  </details>
}
