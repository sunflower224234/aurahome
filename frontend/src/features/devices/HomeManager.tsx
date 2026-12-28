import { ModelPreview } from './ModelPreview'
import { useState } from 'react'
import { request } from '../../api/client'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { useModal } from '../../utils/useModal'
import type { FloorPlanSnapshot } from '../../types/smarthome'

type Backup = { format:string; layout: { name:string }; devices: unknown[]; rules: unknown[] }

import { symbols } from './symbols'

export function HomeManager({close}:{close:()=>void}) {
  const dialog = useModal()
  const { floorplan: plan, types, timeOfDay, dirty, ask, switchPlan, bootstrap, pushToast } = useSmartHomeStore.getState()
  const [code,setCode] = useState(types[0]?.type_code)
  const type = types.find(t=>t.type_code === code)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  async function work(action:()=>Promise<void>) {
    setBusy(true)
    setError('')
    try { await action() } catch(e) { setError(String(e)) } finally { setBusy(false) }
  }
  const [backup, setBackup] = useState<Backup>()
  function preview(data: Backup) {
    if (data.format !== 'homewright-v1' || typeof data.layout?.name !== 'string'
      || !Array.isArray(data.devices) || !Array.isArray(data.rules)) throw Error('请使用完整户型备份文件')
    setBackup(data)
  }
  async function restore(data: Backup, name: string) {
    const body = { ...data, layout: { ...data.layout, name } }
    const created = await request<FloorPlanSnapshot>('/api/restore',{method:'POST',body:JSON.stringify(body)})
    close()
    await switchPlan(created.id)
    pushToast('success','已恢复为新户型')
  }
  const url = '/api/floorplans/'+plan?.id
  return <dialog ref={dialog} data-time={timeOfDay} className="island device-type-sheet layout-settings" onCancel={close}>
    <header className="device-type-sheet-header flex items-center justify-between px-5 py-3">
      <h2 className="font-black">户型与家具库</h2><button className="glass-btn-secondary" onClick={close}>关闭</button>
    </header>
    <div className="space-y-4 overflow-y-auto p-5 text-[13px]">
      {error && <p role="alert">{error}</p>}
      {dirty && <p>请先保存户型修改。</p>}
      <fieldset className="space-y-3" disabled={busy || dirty}>
        <div className="p3-section-title">{plan?.name ?? '暂无户型'}</div>
        <p>备份布局、设备绑定、类型和联动规则。恢复会新建户型，设备从默认状态启动。历史记录和定时任务不随户型复制。</p>
        {backup ? (
          <form className="glass-well space-y-3 p-3" onSubmit={(e) => {
            e.preventDefault()
            const name = String(new FormData(e.currentTarget).get('name')).trim()
            if (!name) return setError('请填写户型名称')
            void work(() => restore(backup, name))
          }}>
            <label>新户型名称<input className="glass-field" required maxLength={64} name="name" defaultValue={backup.layout.name + ' 副本'} /></label>
            <p>{backup.devices.length} 台设备 · {backup.rules.length} 条规则</p>
            <div className="flex justify-end gap-2">
              <button className="glass-btn-secondary" type="button" onClick={() => { setBackup(undefined); setError('') }}>取消</button>
              <button className="glass-btn-primary">创建副本</button>
            </div>
          </form>
        ) : <div className="flex flex-wrap gap-2">
          {plan && <>
            <button className="glass-btn-secondary" onClick={()=>work(async()=>{
              const data = await request<Backup>(url+'/backup')
              const a = document.createElement('a')
              a.href = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
              a.download = plan.name+'-完整户型.json'
              a.click()
              window.setTimeout(()=>URL.revokeObjectURL(a.href),1000)
            })}>备份户型</button>
            <button className="glass-btn-secondary" onClick={()=>work(async()=>preview(await request<Backup>(url+'/backup')))}>复制户型</button>
            <button className="glass-btn-secondary" onClick={()=>work(async()=>preview(await request<Backup>(url+'/previous')))}>恢复上次保存前的户型</button>
            <button className="glass-btn-secondary" onClick={()=>work(async()=>{
              const choice = await ask({
                title: '永久删除户型？', detail: '将一并删除户型内的设备、规则和历史记录。此操作无法撤销。',
                matchName: plan.name, confirm: '永久删除', danger: true,
              })
              if (choice !== 'confirm') return
              await request(url+'?plan_revision='+plan.plan_revision,{method:'DELETE'})
              close()
              await bootstrap()
            })}>删除户型</button>
          </>}
          <label className="glass-btn-primary cursor-pointer">恢复备份<input className="hidden" type="file" accept=".json" onChange={e=>{
            const file=e.target.files?.[0]
            e.target.value=''
            if (file) void work(async()=>preview(JSON.parse(await file.text())))
          }} /></label>
        </div>}
      </fieldset>
      <div className="p3-section-title">家具库</div>
      <select className="glass-field w-full" value={code} onChange={e=>setCode(e.target.value)}>
        {types.map(t=><option value={t.type_code} key={t.type_code}>{t.icon_url} {t.display_name} · {t.type_code}</option>)}
      </select>
      {type && <form key={code} onSubmit={e=>{
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        void work(async()=>{
          const data = {...type, display_name:String(form.get('name')).trim(), category:String(form.get('category')).trim(),
            default_w_cm:Number(form.get('w')),default_h_cm:Number(form.get('h')),
            icon_url:form.get('icon') || null, model_url:form.get('model') || null}
          await request('/api/furniture-types/'+encodeURIComponent(code),{method:'PUT',body:JSON.stringify(data)})
          await bootstrap()
          close()
          pushToast('success','已更新类型')
        })
      }}>
        <fieldset disabled={busy || dirty} className="grid grid-cols-2 gap-3">
          <ModelPreview url={type.model_url} />
          <label>名称<input name="name" className="glass-field" required defaultValue={type.display_name}/></label>
          <label>分类<input name="category" className="glass-field" required defaultValue={type.category}/></label>
          <label>默认宽度 cm<input name="w" className="glass-field" type="number" min="1" step="any" required defaultValue={type.default_w_cm}/></label>
          <label>默认深度 cm<input name="h" className="glass-field" type="number" min="1" step="any" required defaultValue={type.default_h_cm}/></label>
          <label>图标<select className="glass-field" name="icon" defaultValue={type.icon_url ?? ''}>
            <option value="">默认</option>{symbols.map(s=><option key={s}>{s}</option>)}
          </select></label>
          <label>3D 模型地址<input className="glass-field" name="model" defaultValue={type.model_url ?? ''}/></label>
          <button className="glass-btn-secondary" type="button" onClick={()=>work(async()=>{
            const choice = await ask({
              title: '删除「' + type.display_name + '」？', detail: '将从家具库移除这个未使用的类型。',
              confirm: '删除类型', danger: true,
            })
            if (choice !== 'confirm') return
            await request('/api/furniture-types/'+encodeURIComponent(code),{method:'DELETE'})
            await bootstrap()
            close()
          })}>删除类型</button>
          <button className="glass-btn-primary">保存类型</button>
        </fieldset>
      </form>}
    </div>
  </dialog>
}
