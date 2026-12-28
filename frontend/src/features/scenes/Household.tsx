import { CalendarClock, Zap } from 'lucide-react'
import './household.css'
import { useEffect, useState } from 'react'
import { request } from '../../api/client'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { useModal } from '../../utils/useModal'

type Job = { id:number; clock:string; weekdays:number[]; enabled:boolean; scene_id:number|null; robot_id:string|null; last_day:string|null; result:string|null }
type Usage = { days:string[]; devices:Array<{id:string;name:string;room:string;watts:number;daily:number[];saved:number}> }
const week = [...'一二三四五六日']
const sum = (n:number[]) => n.reduce((a,b)=>a+b,0)
const amount = (n:number) => n>0 && n<.001?'<0.001':n.toFixed(3)

function HouseholdSheet({id,energy,close}:{id:number;energy:boolean;close:()=>void}) {
  const dialog=useModal()
  const {timeOfDay,scenes,devices,role}=useSmartHomeStore.getState()
  const robot=Object.values(devices).find(d=>d.type_code==='robot')
  const [jobs,show]=useState<Job[]>()
  const [edit,select]=useState<Job>()
  const [stats,load]=useState<Usage>()
  const [error,report]=useState('')
  const [busy,lock]=useState(false)
  const path='/api/floorplans/'+id
  useEffect(()=>{
    if (busy) return
    let live=true
    let timer: number
    const refresh=async()=>{
      try {
        if (energy) {
          const data=await request<Usage>(path+'/energy')
          if (live) load(data)
        } else {
          const data=await request<Job[]>(path+'/jobs')
          if (live) show(data)
        }
      } catch(e){if(live) report(String(e))}
      if (live) timer = window.setTimeout(refresh, 10000)
    }
    void refresh()
    return ()=>{live=false;clearTimeout(timer)}
  },[path,energy,busy])
  async function save(jobId?:number, body?:object) {
    lock(true)
    report('')
    try {
      const next=await request<Job[]>(path+'/jobs'+(jobId?'/'+jobId:''),{
        method:body ? jobId?'PUT':'POST' : 'DELETE',body:JSON.stringify(body),
      })
      show(next)
      select(undefined)
    } catch(e){report(String(e))} finally {lock(false)}
  }
  const totals=stats?.days.map((_,i)=>sum(stats.devices.map(d=>d.daily[i])))??[]
  const weekly = sum(totals)
  const peak = Math.max(...totals)
  const title = energy ? '模拟能耗' : '定时任务'
  const rooms=Array.from(new Set(stats?.devices.map(d=>d.room)))
  return <dialog ref={dialog} aria-label={title} className="island device-type-sheet layout-settings household-sheet" data-time={timeOfDay} onCancel={close}>
    <header className="device-type-sheet-header flex items-center justify-between px-5 py-3">
      <h2 className="font-black">{title}<small>{energy ? 'ENERGY' : 'SCHEDULE'}</small></h2>
      <button className="glass-btn-secondary" onClick={close}>关闭</button>
    </header>
    <div className="min-h-0 space-y-4 overflow-y-auto p-5 text-[13px]">
      {error && <p role="alert">{error}</p>}
      {!error && !(energy ? stats : jobs) && <p role="status">读取中…</p>}
      {energy ? stats && <>
        <div className="usage-total">
          <div>今日用电<strong>{amount(totals[6])} <small>度</small></strong></div>
          <div>近七天<strong>{amount(weekly)} <small>度</small></strong></div>
        </div>
        <figure className="usage-chart" aria-label="近七天模拟用电量，单位为度">
          {stats.days.map((day,i) => (
            <div key={day}>
              <b>{amount(totals[i])}</b>
              <div><i style={{height: (peak ? totals[i] / peak * 100 : 0) + '%'}} /></div>
              <span>{day}</span>
            </div>
          ))}
        </figure>
        <p>本次离家预计节省 {amount(sum(stats.devices.map(d => d.saved)))} 度，按原先开启的设备持续运行估算。</p>
        {weekly > 0 && <>
          <h3 className="p3-section-title">近七天 · 房间占比</h3>
          <div className="flex flex-wrap gap-3">{rooms.map(room => (
            <span key={room}>{room} {Math.round(100 * sum(stats.devices.filter(d => d.room === room).map(d => sum(d.daily))) / weekly)}%</span>
          ))}</div>
        </>}
        <h3 className="p3-section-title">设备用电排行 · 模拟功率</h3>
        <p>仅统计带电源开关的设备。根据开关记录和功率估算，修改功率会重算近七天数据。</p>
        {[...stats.devices].sort((a,b)=>sum(b.daily)-sum(a.daily)).map(d=><form key={d.id} className="watts-line" onSubmit={async e=>{
          e.preventDefault()
          const watts=Number(new FormData(e.currentTarget).get('watts'))
          lock(true)
          try {
            await request('/api/devices/'+encodeURIComponent(d.id)+'/watts',{method:'PUT',body:JSON.stringify({watts})})
            report('')
          } catch(e){report(String(e))} finally {lock(false)}
        }}>
          <span className="truncate" title={d.name}>{d.name} · {amount(sum(d.daily))} 度</span>
          <input className="glass-field w-24" aria-label={d.name+'功率'} name="watts" required type="number" min={.01} max={100000} step="any" defaultValue={d.watts} disabled={role!=='admin'}/> W
          {role==='admin' && <button disabled={busy} className="glass-btn-secondary">应用</button>}
        </form>)}
      </> : jobs && <>
        <p>按北京时间每周重复，每天最多触发一次。服务关闭时错过的任务不会补发。删除关联场景会同步删除定时任务。</p>
        <form key={edit?.id??0} className="glass-well space-y-3 p-3" onSubmit={e=>{
          e.preventDefault()
          const values=new FormData(e.currentTarget)
          const weekdays=values.getAll('days').map(Number)
          if(!weekdays.length) return report('请至少选择一天')
          const target=String(values.get('target'))
          void save(edit?.id,{weekdays,clock:values.get('time'),enabled:edit?.enabled??true,
            ...(target==='robot'?{robot_id:robot?.deviceId}:{scene_id:Number(target)})})
        }}>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
            <label>执行内容<select className="glass-field" required name="target" aria-label="任务目标" defaultValue={edit?.robot_id?'robot':edit?.scene_id??''}>
              {scenes.map(s=><option key={s.id} value={s.id}>{s.name}{s.enabled?'':'（已停用）'}</option>)}
              {robot && <option value="robot">全屋清扫</option>}
            </select></label>
            <label>时间<input className="glass-field" name="time" aria-label="执行时间" required type="time" defaultValue={edit?.clock??'07:00'}/></label>
          </div>
          <div className="weekly-days" role="group" aria-label="重复日期">{week.map((label,i)=><label key={label}><input type="checkbox" name="days" value={i} defaultChecked={edit?edit.weekdays.includes(i):i<5}/> 周{label}</label>)}</div>
          {!scenes.length && !robot && <p>请先添加场景或布置扫地机器人。</p>}
          <button className="glass-btn-primary" disabled={busy || (!scenes.length && !robot)}>{edit?'保存任务':'添加任务'}</button>
          {edit && <button className="glass-btn-secondary" type="button" onClick={()=>select(undefined)}>取消</button>}
        </form>
        <h3 className="p3-section-title">任务列表 · {jobs.length}</h3>
        {jobs.map(j=><div key={j.id} className="glass-card space-y-2 p-3">
          <strong>{j.clock} · {j.robot_id?'全屋清扫':scenes.find(s=>s.id===j.scene_id)?.name} · 周{j.weekdays.map(n=>week[n]).join('、')}</strong>
          {j.last_day && <p>{j.last_day} · {j.result}</p>}
          <div className="flex gap-2">
            <button className="glass-btn-secondary" disabled={busy} onClick={()=>select(j)}>编辑</button>
            <button className="glass-btn-secondary" disabled={busy} onClick={()=>save(j.id,{clock:j.clock,weekdays:j.weekdays,scene_id:j.scene_id,robot_id:j.robot_id,enabled:!j.enabled})}>{j.enabled?'停用':'启用'}</button>
            <button className="glass-btn-secondary" disabled={busy} data-tone="danger" onClick={async () => {
              const choice = await useSmartHomeStore.getState().ask({
                title: '删除 ' + j.clock + ' 的任务？', detail: '删除后不再按这个时间执行，场景和设备会保留。',
                confirm: '删除任务', danger: true,
              })
              if (choice === 'confirm') await save(j.id)
            }}>删除</button>
          </div>
        </div>)}
      </>}
    </div>
  </dialog>
}

export function Household() {
  const id=useSmartHomeStore(s=>s.floorplan?.id)
  const role=useSmartHomeStore(s=>s.role)
  const [sheet,open]=useState<'jobs'|'energy'>()
  return id && role!=='guest' ? <div className="flex gap-2">
    {role==='admin' && <button className="glass-btn-secondary flex-1" onClick={()=>open('jobs')}><CalendarClock size={16} />定时任务</button>}
    <button className="glass-btn-secondary flex-1" onClick={()=>open('energy')}><Zap size={16} />模拟能耗</button>
    {sheet && <HouseholdSheet id={id} energy={sheet==='energy'} close={()=>open(undefined)}/>}
  </div> : null
}
