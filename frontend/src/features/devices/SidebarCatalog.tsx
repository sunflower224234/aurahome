import { useState, type CSSProperties } from 'react'
import { AirVent, Armchair, Blinds, Bot, Lamp, Search, SlidersHorizontal } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { DeviceProjection } from '../../types/smarthome'
import { ENUM_LABELS } from '../../utils/labels'
import { triggerP3RSparks, triggerP3RTransition } from '../../utils/p3rMotion'
import { playP3RBladeTick } from '../../utils/sound'

const DEVICE_ICONS = { lamp: Lamp, ac: AirVent, curtain: Blinds, robot: Bot }

export function SidebarCatalog() {
  const role = useSmartHomeStore((s) => s.role)
  const mode = useSmartHomeStore((s) => s.mode)
  const planSaving = useSmartHomeStore((s) => s.planSaving)
  const floorplan = useSmartHomeStore((s) => s.floorplan)
  const types = useSmartHomeStore((s) => s.types)
  const devices = useSmartHomeStore((s) => s.devices)
  const robotTracks = useSmartHomeStore((s) => s.robotTracks)
  const robotStarting = useSmartHomeStore((s) => s.robotStarting)
  const filterRoomId = useSmartHomeStore((s) => s.filterRoomId)
  const searchQuery = useSmartHomeStore((s) => s.searchQuery)
  const selectedDeviceId = useSmartHomeStore((s) => s.selectedDeviceId)
  const selectedFurnitureId = useSmartHomeStore((s) => s.selectedFurnitureId)
  const {
    setMode, setFilterRoom, setSearchQuery, selectItem, sendDeviceCommand, startRobotClean,
    stopRobotClean, setRightTab,
  } = useSmartHomeStore.getState()

  const [typeFilter, setTypeFilter] = useState('')
  const rooms = floorplan?.rooms ?? []
  const roomByItem = new Map(floorplan?.furniture.map((item) => [item.id, item.roomId]))
  const deviceList = Object.values(devices)
  const typeCodes = new Set(deviceList.map((device) => device.type_code))
  const availableTypes = types.filter((type) => typeCodes.has(type.type_code))
  const activeType = typeCodes.has(typeFilter) ? typeFilter : undefined
  const query = searchQuery.trim().toLowerCase()
  const groups = [...rooms, { id: null, name: '未分配' }].map(({ id, name }) => ({
    id,
    name,
    devices: deviceList.filter((device) => {
      if (activeType && device.type_code !== activeType) return false
      const roomId = device.furnitureId == null ? device.roomId : roomByItem.get(device.furnitureId)
      const matchesRoom = id === null ? !rooms.some((room) => room.id === roomId) : roomId === id
      return matchesRoom && (device.name ?? device.deviceId).toLowerCase().includes(query)
    }),
  }))
  const visibleGroups = groups.filter(({ id, devices }) => devices.length > 0 && (filterRoomId === null || id === filterRoomId))

  function isDeviceOn({ deviceId, type_code, current_state }: DeviceProjection) {
    if (type_code === 'curtain') return Number(current_state.open_percent) > 0
    if (type_code !== 'robot') return current_state.power === true
    const pose = robotTracks[deviceId]?.pose
    return pose?.floorPlanId === floorplan?.id && pose?.plan_revision === floorplan?.plan_revision
      && (pose?.state === 'cleaning' || pose?.state === 'returning' || pose?.state === 'charging')
  }
  const runningCount = deviceList.filter((device) => device.online_status === 'online' && isDeviceOn(device)).length

  let staggerIndex = 0

  function renderDevice(device: DeviceProjection) {
    const { deviceId, furnitureId, name = '设备', type_code: code, current_state: state } = device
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
            <Icon size={15} />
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
        <h2 id="catalog-title">设备</h2>
        <span className="p3-count-tag">{runningCount} ON</span>
      </header>
      <div className="space-y-2 px-3 pt-2.5 pb-2">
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
            <ul className="space-y-1.5">{group.devices.map(renderDevice)}</ul>
          </section>
        ))}
        {visibleGroups.length === 0 && <p className="px-2 py-3 text-xs text-(--text-secondary)">无匹配设备</p>}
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
