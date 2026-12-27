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
  const [jobs,show]=useState<Job[]>([])
  const [edit,select]=useState<Job>()
  const [stats,load]=useState<Usage>()
  const [error,report]=useState('')
  const [busy,lock]=useState(false)
  const path='/api/floorplans/'+id
  useEffect(()=>{
    let live=true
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
    }
    void refresh()
    const timer=window.setInterval(refresh,10000)
    return ()=>{live=false;clearInterval(timer)}
  },[path,energy])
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
  const rooms=Array.from(new Set(stats?.devices.map(d=>d.room)))
  return <dialog ref={dialog} className="island device-type-sheet layout-settings" data-time={timeOfDay} onCancel={close}>
    <header className="device-type-sheet-header flex items-center justify-between px-5 py-3">
      <h2 className="font-black">{energy?'模拟能耗':'定时任务'}</h2>
      <button className="glass-btn-secondary" onClick={close}>关闭</button>
    </header>
    <div className="min-h-0 space-y-4 overflow-y-auto p-5 text-[13px]">
      {error && <p role="alert">{error}</p>}
      {energy ? stats && <>
        <div className="glass-well space-y-2 p-3">
          <strong>今日 {amount(totals[6])} 度 · 近七天 {amount(sum(totals))} 度</strong>
          <p>当前离家期间预计节省 {amount(sum(stats.devices.map(d=>d.saved)))} 度，按原先开启的设备持续运行估算。</p>
          <p>仅统计有电源开关的设备。根据开关记录与当前功率估算，修改功率会重算近七天数据。</p>
        </div>
        {stats.days.map((day,i)=><div key={day} className="flex items-center gap-3">
          <span>{day}</span><progress className="min-w-0 flex-1" value={totals[i]} max={Math.max(.00001,...totals)}/>
          <span>{amount(totals[i])} 度</span>
        </div>)}
        <div className="p3-section-title">近七天 · 房间占比</div>
        <div className="flex flex-wrap gap-3">{rooms.map(room=><span key={room}>{room} {Math.round(100*sum(stats.devices.filter(d=>d.room===room).map(d=>sum(d.daily)))/(sum(totals)||1))}%</span>)}</div>
        <div className="p3-section-title">设备用电排行 · 模拟功率</div>
        {[...stats.devices].sort((a,b)=>sum(b.daily)-sum(a.daily)).map(d=><form key={d.id} className="flex flex-wrap items-center gap-2" onSubmit={async e=>{
          e.preventDefault()
          const watts=Number(new FormData(e.currentTarget).get('watts'))
          try {
            await request('/api/devices/'+encodeURIComponent(d.id)+'/watts',{method:'PUT',body:JSON.stringify({watts})})
            load(await request<Usage>(path+'/energy'))
            report('')
          } catch(e){report(String(e))}
        }}>
          <span className="mr-auto">{d.name} · {amount(sum(d.daily))} 度</span>
          <input className="glass-field w-24" aria-label={d.name+'功率'} name="watts" required type="number" min={.01} max={100000} step="any" defaultValue={d.watts} disabled={role!=='admin'}/> W
          {role==='admin' && <button className="glass-btn-secondary">应用</button>}
        </form>)}
      </> : <>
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
          <div className="flex flex-wrap gap-2">
            <select className="glass-field" required name="target" aria-label="任务目标" defaultValue={edit?.robot_id?'robot':edit?.scene_id??''}>
              {scenes.map(s=><option key={s.id} value={s.id}>{s.name}{s.enabled?'':'（已停用）'}</option>)}
              {robot && <option value="robot">全屋清扫</option>}
            </select>
            <input className="glass-field" name="time" aria-label="执行时间" required type="time" defaultValue={edit?.clock??'07:00'}/>
          </div>
          <div className="flex flex-wrap gap-2">{week.map((label,i)=><label key={label}><input type="checkbox" name="days" value={i} defaultChecked={edit?edit.weekdays.includes(i):i<5}/> 周{label}</label>)}</div>
          <button className="glass-btn-primary" disabled={busy}>{edit?'保存任务':'添加任务'}</button>
          {edit && <button className="glass-btn-secondary" type="button" onClick={()=>select(undefined)}>取消</button>}
        </form>
        {jobs.map(j=><div key={j.id} className="glass-card space-y-2 p-3">
          <strong>{j.clock} · {j.robot_id?'全屋清扫':scenes.find(s=>s.id===j.scene_id)?.name} · 周{j.weekdays.map(n=>week[n]).join('、')}</strong>
          {j.last_day && <p>{j.last_day} · {j.result}</p>}
          <div className="flex gap-2">
            <button className="glass-btn-secondary" disabled={busy} onClick={()=>select(j)}>编辑</button>
            <button className="glass-btn-secondary" disabled={busy} onClick={()=>save(j.id,{clock:j.clock,weekdays:j.weekdays,scene_id:j.scene_id,robot_id:j.robot_id,enabled:!j.enabled})}>{j.enabled?'停用':'启用'}</button>
            <button className="glass-btn-secondary" disabled={busy} onClick={()=>window.confirm('删除该定时任务？') && save(j.id)}>删除</button>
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
    {role==='admin' && <button className="glass-btn-secondary flex-1" onClick={()=>open('jobs')}>定时任务</button>}
    <button className="glass-btn-secondary flex-1" onClick={()=>open('energy')}>模拟能耗</button>
    {sheet && <HouseholdSheet id={id} energy={sheet==='energy'} close={()=>open(undefined)}/>}
  </div> : null
}
