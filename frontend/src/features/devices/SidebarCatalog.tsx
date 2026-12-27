import { useState, type CSSProperties } from 'react'
import { AirVent, Armchair, Blinds, Bot, Lamp, Search, SlidersHorizontal } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { DeviceProjection } from '../../types/smarthome'
import { ENUM_LABELS } from '../../utils/labels'
import { triggerP3RSparks, triggerP3RTransition } from '../../utils/p3rMotion'
import { playP3RBladeTick } from '../../utils/sound'

const DEVICE_ICONS = { lamp: Lamp, ac: AirVent, curtain: Blinds, robot: Bot }

export function SidebarCatalog({ onNewHome }: { onNewHome: () => void }) {
  const role = useSmartHomeStore((s) => s.role)
  const mode = useSmartHomeStore((s) => s.mode)
  const planSaving = useSmartHomeStore((s) => s.planSaving)
  const plans = useSmartHomeStore((s) => s.plans)
  const floorplan = useSmartHomeStore((s) => s.mode === 'edit' ? s.draftPlan : s.floorplan)
  const loading = useSmartHomeStore((s) => s.loading)
  const types = useSmartHomeStore((s) => s.types)
  const devices = useSmartHomeStore((s) => s.devices)
  const robotTracks = useSmartHomeStore((s) => s.robotTracks)
  const robotStarting = useSmartHomeStore((s) => s.robotStarting)
  const selectedRoomId = useSmartHomeStore((s) => s.filterRoomId)
  const searchQuery = useSmartHomeStore((s) => s.searchQuery)
  const selectedDeviceId = useSmartHomeStore((s) => s.selectedDeviceId)
  const selectedFurnitureId = useSmartHomeStore((s) => s.selectedFurnitureId)
  const {
    setMode, setFilterRoom, setSearchQuery, selectItem, sendDeviceCommand, startRobotClean,
    stopRobotClean, setRightTab, switchPlan,
  } = useSmartHomeStore.getState()

  const [typeFilter, setTypeFilter] = useState('')
  const rooms = floorplan?.rooms ?? []
  const filterRoomId = rooms.some((room) => room.id === selectedRoomId) ? selectedRoomId : null
  const [kind, setKind] = useState('全部')
  const items = floorplan?.furniture ?? []
  const deviceList = Object.values(devices)
  const typeCodes = new Set([...deviceList, ...items].map((d) => d.type_code))
  const availableTypes = types.filter((type) => typeCodes.has(type.type_code))
  const activeType = typeCodes.has(typeFilter) ? typeFilter : undefined
  const query = searchQuery.trim().toLowerCase()
  const matches = (code: string, name: string) => (!activeType || code === activeType) && name.toLowerCase().includes(query)
  const bound = new Map(items.filter((item) => item.deviceId).map((item) => [item.deviceId, item]))
  const controllable = new Set(types.filter((type) => type.capabilities.length).map((type) => type.type_code))
  const groups = rooms.map(({ id, name }) => ({
    id, name,
    devices: kind === '家具' ? [] : deviceList.filter((device) => {
      const item = bound.get(device.deviceId)
      return (item ? item.roomId : device.roomId) === id && matches(device.type_code, item?.name ?? device.name!)
    }),
    objects: items.filter((item) => item.roomId === id && !item.deviceId && matches(item.type_code, item.name)
      && (kind === '全部' || (kind === '设备') === controllable.has(item.type_code))),
  }))
  const visibleGroups = groups.filter(({ id, devices, objects }) =>
    (devices.length || objects.length) && (filterRoomId === null || id === filterRoomId))

  function isDeviceOn({ deviceId, type_code, current_state }: DeviceProjection) {
    if (type_code === 'curtain') return Number(current_state.open_percent) > 0
    if (type_code !== 'robot') return current_state.power === true
    const pose = robotTracks[deviceId]?.pose
    return pose?.floorPlanId === floorplan?.id && pose?.plan_revision === floorplan?.plan_revision
      && (pose?.state === 'cleaning' || pose?.state === 'returning' || pose?.state === 'charging' || pose?.state === 'paused')
  }
  const runningCount = deviceList.filter((device) => device.online_status === 'online' && isDeviceOn(device)).length

  let staggerIndex = 0

  function renderDevice(device: DeviceProjection) {
    const { deviceId, type_code: code, current_state: state } = device
    const item = bound.get(deviceId)
    const furnitureId = item?.id
    const name = item?.name ?? device.name
    const selected = selectedDeviceId === deviceId || (furnitureId != null && selectedFurnitureId === furnitureId)
    const lamp = code === 'lamp'
    const curtain = code === 'curtain'
    const robot = code === 'robot'
    const pose = robotTracks[deviceId]?.pose
    const isOn = isDeviceOn(device)
    const type = types.find((item) => item.type_code === code)
    const hasPower = type?.capabilities.some((spec) => spec.cap_key === 'power' && spec.writable) === true
    const hasSwitch = (robot || curtain || hasPower) && (role !== 'guest' || type?.category === 'lighting')
    const Icon = DEVICE_ICONS[code as keyof typeof DEVICE_ICONS] ?? SlidersHorizontal

    let summary = isOn ? '运行' : '关闭'
    if (code === 'ac' && isOn) summary = (ENUM_LABELS[String(state.mode)] ?? '运行') + ' ' + state.target_temp + '°C'
    if (lamp && isOn) summary = state.brightness + '%'
    if (curtain) summary = state.open_percent + '%'
    if (robot) summary = Math.round(Number(pose?.battery ?? state.battery)) + '%'
    if (device.online_status === 'offline') summary = '离线'

    const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
      triggerP3RSparks(event.clientX, event.clientY)
      if (robot) {
        setRightTab('robot')
        if (isOn) void stopRobotClean()
        else void startRobotClean(true)
      } else if (curtain) {
        void sendDeviceCommand(deviceId, 'open_percent', isOn ? 0 : 100)
      } else {
        void sendDeviceCommand(deviceId, 'power', !isOn)
      }
    }

    const rowIdx = Math.min(staggerIndex++, 8)

    return (
      <li
        key={deviceId}
        className="device-row p3-stagger-item"
        style={{ '--stagger': rowIdx } as CSSProperties}
        data-selected={selected}
        data-on={isOn}
        data-lamp={lamp}
      >
        <button
          type="button"
          onClick={() => {
            if (!selected) playP3RBladeTick()
            selectItem(furnitureId ?? null, deviceId)
          }}
          aria-pressed={selected}
          className="device-row-select"
        >
          <span className="device-medallion" aria-hidden="true">
            {type?.icon_url || <Icon size={15} />}
          </span>
          <span className="min-w-0">
            <span title={name} className="device-row-name block truncate text-[13px] font-bold">{name}</span>
            <span className="device-row-meta block truncate text-[11px] tabular-nums">{summary}</span>
          </span>
        </button>
        {hasSwitch && (
          <button
            type="button"
            role="switch"
            className="device-switch"
            data-lamp={lamp}
            aria-checked={isOn}
            aria-label={name}
            disabled={device.online_status === 'offline' || (robot && (robotStarting || mode === 'edit'))}
            onClick={toggle}
          >
            <i className="device-switch-thumb" aria-hidden="true" />
            <span className="device-switch-on" aria-hidden="true">ON</span>
            <span className="device-switch-off" aria-hidden="true">OFF</span>
          </button>
        )}
      </li>
    )
  }

  return (
    <aside className="island home-catalog" aria-labelledby="catalog-title">
      <div className="p3-panel-bg-layer" aria-hidden="true">
        <div className="p3-panel-watermark p3-panel-watermark-left">
          <strong>DEVICES</strong>
        </div>
      </div>

      <header className="catalog-heading">
        <h2 id="catalog-title" className="min-w-0 flex-1">
          <select className="home-picker" aria-label="切换户型" disabled={loading || planSaving} value={floorplan?.id ?? ''}
            onChange={(event) => {
              if (event.target.value === 'new') onNewHome()
              else void switchPlan(Number(event.target.value))
            }}>
            {!floorplan && <option value="">暂无户型</option>}
            {plans.map((p) => <option value={p.id} key={p.id}>{p.name}</option>)}
            {role === 'admin' && <option value="new">＋ 新建空白户型</option>}
          </select>
        </h2>
        <span className="p3-count-tag">{runningCount} ON</span>
      </header>
      <div className="space-y-2 px-3 pt-2.5 pb-2">
        <div role="group" aria-label="物品分类" className="segments grid grid-cols-3">
          {['全部', '设备', '家具'].map((k) => <button key={k} type="button" aria-pressed={k === kind}
            onClick={() => { setKind(k); setTypeFilter('') }}>{k}</button>)}
        </div>
        <div className="glass-well catalog-search">
          <Search className="size-3.5 shrink-0 text-(--text-secondary)" aria-hidden="true" />
          <input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            aria-label="搜索"
            placeholder="搜索"
            className="min-w-0 w-full bg-transparent text-xs outline-none placeholder:text-(--text-secondary)"
          />
          <select aria-label="设备类型筛选" value={activeType ?? ''} onChange={(event) => setTypeFilter(event.target.value)}
            className="max-w-22 cursor-pointer bg-transparent text-[11px] font-bold">
            <option value="">全部类型</option>
            {availableTypes.map((t) => <option key={t.type_code} value={t.type_code}>{t.display_name}</option>)}
          </select>
        </div>
        {rooms.length > 0 && (
          <div className="flex flex-wrap gap-1" aria-label="房间">
            {[{ id: null, name: '全屋' }, ...rooms].map(({ id, name }) => (
              <button
                key={id ?? 'all'}
                type="button"
                aria-pressed={filterRoomId === id}
                onClick={() => {
                  if (filterRoomId !== id) playP3RBladeTick()
                  setFilterRoom(id)
                }}
                className="glass-choice catalog-filter"
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>

      <div key={filterRoomId ?? 'all'} className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overflow-x-hidden px-3 pb-3">
        {visibleGroups.map((group) => (
          <section key={group.id ?? 'unassigned'} aria-label={group.name}>
            <h3 className="p3-room-label">{group.name}</h3>
            <ul className="space-y-1.5">
              {group.devices.map(renderDevice)}
              {group.objects.map((item) => {
                const Icon = DEVICE_ICONS[item.type_code as keyof typeof DEVICE_ICONS] ?? Armchair
                return (
                  <li key={item.id} className="device-row" data-selected={item.id === selectedFurnitureId}>
                    <button type="button" className="device-row-select" aria-pressed={item.id === selectedFurnitureId}
                      onClick={() => selectItem(item.id, null)}>
                      <span className="device-medallion">{types.find(t => t.type_code === item.type_code)?.icon_url || <Icon size={15} />}</span>
                      <span className="min-w-0">
                        <span className="device-row-name block truncate text-[13px] font-bold">{item.name}</span>
                        <span className="device-row-meta block truncate text-[11px]">{item.id < 0 && controllable.has(item.type_code) && '待绑定 · '}{item.w_cm} × {item.h_cm} cm</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
        {visibleGroups.length === 0 && <p className="px-2 py-3 text-xs text-(--text-secondary)">无匹配物品</p>}
      </div>
      {role === 'admin' && (
        <div className="catalog-footer">
          <button
            type="button"
            className="glass-btn-secondary w-full"
            aria-pressed={mode === 'edit'}
            disabled={planSaving}
            onClick={(event) => {
              const next = mode === 'edit' ? 'monitor' : 'edit'
              triggerP3RSparks(event.clientX, event.clientY)
              triggerP3RTransition('arc-wipe', next === 'edit' ? 'FURNISH' : 'CONTROL', next === 'edit' ? '布置房间' : '居家控制', next === 'edit' ? '02' : '01')
              setMode(next)
            }}
          >
            <Armchair size={15} aria-hidden="true" /> {mode === 'edit' ? '退出布置' : '布置房间'}
          </button>
        </div>
      )}
    </aside>
  )
}
