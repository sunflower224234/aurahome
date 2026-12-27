import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { api, request } from '../../api/client'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { FloorPlanSnapshot, RobotTrack, Zone } from '../../types/smarthome'
import { ROBOT_STATE_LABELS } from '../../utils/labels'

type RecordItem = {id:string;start:string;end?:string;status:string;revision:number;count:number;total:number;step:number;battery:number}
type Props = {plan:FloorPlanSnapshot;robot:string;locked:boolean}

export function CleaningTools({plan,robot,locked}:Props) {
  const {planRobotClean,pushToast,role,bootstrap} = useSmartHomeStore.getState()
  const [order,sort]=useState<number[]>([])
  const [area,select]=useState<Zone>()
  const anchor=useRef<DOMPoint|null>(null)
  const [history,setHistory]=useState<RecordItem[]>([])
  const [trace,play]=useState<number[][]>([])
  const [index,seek]=useState(0)
  const [running,toggle]=useState(false)
  const url='/api/robots/'+encodeURIComponent(robot)
  const point=(e:PointerEvent<SVGSVGElement>)=>{
    const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse())
    return new DOMPoint(Math.round(Math.min(plan.width_cm,Math.max(p.x,0))),Math.round(Math.min(plan.height_cm,Math.max(p.y,0))))
  }
  function drag(e:PointerEvent<SVGSVGElement>) {
    const a=anchor.current
    if (!a) return
    const b=point(e)
    select({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)})
  }
  async function save(exclusions:Zone[]) {
    if (useSmartHomeStore.getState().dirty) return pushToast('info','请先保存户型')
    try {
      await api.saveFloorplan({...plan,exclusions},[],[])
      await bootstrap()
      pushToast('success','已更新禁扫区，请重新规划')
    } catch(e) {pushToast('error',String(e))}
  }
  useEffect(()=>{
    if (!running || index >= trace.length) return
    const timer=window.setInterval(()=>seek(i=>Math.min(i+1,trace.length)),65)
    return ()=>window.clearInterval(timer)
  },[trace,running,index])
  const valid=area && area.width>0 && area.height>0
  return <details className="glass-well space-y-2 p-3 text-xs">
    <summary className="cursor-pointer">分区清扫 · 禁扫区 · 历史回放</summary>
    <p>按顺序点选房间，或拖框选择清扫范围。红色区域全程避让。</p>
    <div className="flex flex-wrap gap-1">{plan.rooms.map(r=><button key={r.id}
      className={order.includes(r.id)?'glass-btn-primary':'glass-btn-secondary'}
      onClick={()=>{select(undefined);sort(order.includes(r.id)?order.filter(v=>v!==r.id):[...order,r.id])}}>
      {order.includes(r.id) && (order.indexOf(r.id)+1)+' · '}{r.name}</button>)}</div>
    <svg className="w-full touch-none cursor-crosshair" viewBox={'0 0 '+plan.width_cm+' '+plan.height_cm}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);anchor.current=point(e);sort([]);play([]);seek(0);select(undefined)}}
      onPointerMove={drag} onPointerUp={e=>{drag(e);anchor.current=null}} onPointerCancel={()=>{anchor.current=null}}>
      {plan.rooms.map(r=><polygon key={r.id} points={r.polygon.map(p=>p.x_cm+','+p.y_cm).join(' ')} fill="var(--accent-primary)" opacity={order.includes(r.id)?.42:.1}/>)}
      {plan.walls.map(w=><line key={w.id} stroke="currentColor" strokeWidth={w.thickness_cm} x1={w.start.x_cm} y1={w.start.y_cm} x2={w.end.x_cm} y2={w.end.y_cm}/>)}
      {plan.furniture.filter(f=>f.blocks_robot).map(f=><rect key={f.id} x={f.x_cm-f.w_cm/2} y={f.y_cm-f.h_cm/2} width={f.w_cm} height={f.h_cm} fill="currentColor" opacity={.5} transform={`rotate(${f.rot_deg} ${f.x_cm} ${f.y_cm})`}/>)}
      {plan.dock && <circle cx={plan.dock.x_cm} cy={plan.dock.y_cm} r={18} fill="var(--accent-primary)"/>}
      {plan.exclusions?.map((z,i)=><rect key={i} {...z} fill="#ef4444" opacity={.65}/>)}
      {area && <rect {...area} fill="var(--accent-primary)" opacity={.45}/>}
      {index>0 && trace.length>0 && <polyline points={trace.slice(0,index).map(p=>p.join(',')).join(' ')} fill="none" stroke="var(--accent-primary)" strokeWidth={10}/>}
    </svg>
    <div className="flex flex-wrap gap-1">
      <button className="glass-btn-primary" disabled={locked || (!valid && !order.length)}
        onClick={()=>planRobotClean(null,{area:valid?area:null,roomOrder:order})}>规划选区</button>
      {role==='admin' && <>
        <button className="glass-btn-secondary" disabled={locked || !valid} onClick={()=>area && save([...(plan.exclusions??[]),area])}>设为禁扫</button>
        {plan.exclusions?.map((_,i)=><button key={i} disabled={locked} className="glass-btn-secondary" onClick={()=>save(plan.exclusions!.filter((_,j)=>i!==j))}>移除禁扫 {i+1}</button>)}
      </>}
      <button className="glass-btn-secondary" onClick={async()=>{
        try { setHistory(await request<RecordItem[]>(url+'/history')) } catch(e) {pushToast('error',String(e))}
      }}>查询清扫记录</button>
    </div>
    {!!trace.length && <div className="flex gap-2">
      <button className="glass-btn-secondary" onClick={()=>{if(index===trace.length) { seek(0); toggle(true) } else toggle(!running)}}>{running && index<trace.length?'暂停':'播放'}</button>
      <input type="range" aria-label="回放进度" min={0} max={trace.length} value={index} onChange={e=>seek(Number(e.target.value))}/>
    </div>}
    {history.map(h=><div key={h.id} className="glass-card p-2">
      <p>{new Date(h.start).toLocaleString()} · {ROBOT_STATE_LABELS[h.status] ?? h.status}</p>
      <p>{(h.count*h.step*h.step/10000).toFixed(1)} ㎡ · {Math.round(h.count/h.total*100)}% · 剩余 {h.total-h.count} 格 · 电量 {Math.round(h.battery)}%</p>
      {h.end && <p>耗时 {Math.round((Date.parse(h.end)-Date.parse(h.start))/1000)} 秒</p>}
      {h.revision===plan.plan_revision ? <button className="glass-btn-secondary" onClick={async()=>{
        try {
          const record=await request<RobotTrack>(url+'/trajectory?taskId='+encodeURIComponent(h.id))
          select(undefined);play(record.trace);seek(1);toggle(true)
        } catch(e) {pushToast('error',String(e))}
      }}>回放轨迹</button> : '旧版户型，仅显示统计'}
    </div>)}
  </details>
}
