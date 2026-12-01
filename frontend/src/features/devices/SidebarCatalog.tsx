import { useState } from 'react'
import { AirVent, Blinds, Bot, Lamp, Plus, Search, SlidersHorizontal } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { DeviceProjection } from '../../types/smarthome'
import { ENUM_LABELS } from '../../utils/labels'

interface Props {
  onOpenAddType: () => void
}

const DEVICE_ICONS = { lamp: Lamp, ac: AirVent, curtain: Blinds, robot: Bot }

export function SidebarCatalog({ onOpenAddType }: Props) {
  const {
    role, floorplan, types, devices, robotTracks, robotStarting, filterRoomId, searchQuery,
    selectedDeviceId, selectedFurnitureId, setFilterRoom, setSearchQuery, selectItem,
    addItemToRoom, sendDeviceCommand, startRobotClean, stopRobotClean, setRightTab,
  } = useSmartHomeStore()
  const [tab, setTab] = useState<'devices' | 'library'>('devices')

  const rooms = floorplan?.rooms ?? []
  const query = searchQuery.trim().toLowerCase()
  const groups = [...rooms, { id: null, name: '未分配房间' }].map(({ id, name }) => ({
    id,
    name,
    devices: Object.values(devices).filter((device) => {
      const roomId = device.roomId ?? floorplan?.furniture.find((item) => item.id === device.furnitureId)?.roomId
      const matchesRoom = id === null ? !rooms.some((room) => room.id === roomId) : roomId === id
      return matchesRoom && (device.name ?? device.deviceId).toLowerCase().includes(query)
    }),
  }))
  const visibleGroups = groups.filter(({ id, devices }) => devices.length > 0 && (filterRoomId === null || id === filterRoomId))

  function renderDevice(device: DeviceProjection) {
    const { deviceId, furnitureId, name = '设备', type_code: code, current_state: state } = device
    const selected = selectedDeviceId === deviceId || (furnitureId != null && selectedFurnitureId === furnitureId)
    const lamp = code === 'lamp'
    const curtain = code === 'curtain'
    const robot = code === 'robot'
    const pose = robotTracks[deviceId]?.pose
    const robotActive = pose?.floorPlanId === floorplan?.id && pose?.plan_revision === floorplan?.plan_revision
      && (pose?.state === 'cleaning' || pose?.state === 'returning' || pose?.state === 'charging')
    const isOn = robot ? robotActive : curtain ? Number(state.open_percent) > 0 : state.power === true
    const type = types.find((item) => item.type_code === code)
    const hasPower = type?.capabilities.some((spec) => spec.cap_key === 'power' && spec.writable) === true
    const hasSwitch = (robot || curtain || hasPower) && (role !== 'guest' || type?.category === 'lighting')
    const Icon = DEVICE_ICONS[code as keyof typeof DEVICE_ICONS] ?? SlidersHorizontal

    let summary = isOn ? '运行中' : '已关闭'
    if (code === 'ac' && isOn) summary = (ENUM_LABELS[String(state.mode)] ?? '运行') + ' · ' + state.target_temp + '°C'
    if (lamp && isOn) summary = '亮度 ' + state.brightness + '%'
    if (curtain) summary = '开合 ' + state.open_percent + '%'
    if (robot) summary = '电量 ' + Math.round(Number(pose?.battery ?? state.battery)) + '%'
    if (device.online_status === 'offline') summary = '离线'

    const toggle = () => {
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

    return (
      <li key={deviceId} className="device-row" data-selected={selected} data-on={isOn} data-lamp={lamp}>
        <button
          type="button"
          onClick={() => selectItem(furnitureId ?? null, deviceId)}
          aria-pressed={selected}
          className="device-row-select"
        >
          <span className="device-medallion" aria-hidden="true">
            <Icon size={16} />
          </span>
          <span className="min-w-0">
            <span title={name} className="block truncate text-[13px] font-medium">{name}</span>
            <span className="block truncate text-[11px] text-(--text-secondary)">{summary}</span>
          </span>
        </button>
        {hasSwitch && (
          <button
            type="button"
            role="switch"
            className="device-switch"
            data-lamp={lamp}
            aria-checked={isOn}
            aria-label={name + '快捷开关'}
            disabled={robot && robotStarting}
            onClick={toggle}
          >
            <span aria-hidden="true" />
          </button>
        )}
      </li>
    )
  }

  return (
    <aside className="island home-catalog" aria-label="设备与家具">
      <div className="segments catalog-tabs" aria-label="目录">
        <button type="button" aria-pressed={tab === 'devices'} onClick={() => setTab('devices')}>
          设备列表
        </button>
        <button type="button" aria-pressed={tab === 'library'} onClick={() => setTab('library')}>
          家具库
        </button>
      </div>

      {tab === 'devices' ? (
        <>
          <div className="space-y-2 px-3 pt-3 pb-2">
            <label className="glass-well catalog-search">
              <Search className="size-3.5 shrink-0 text-(--text-secondary)" aria-hidden="true" />
              <input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                aria-label="搜索设备"
                placeholder="搜索设备"
                className="min-w-0 w-full bg-transparent text-xs outline-none placeholder:text-(--text-secondary)"
              />
            </label>
            {rooms.length > 0 && (
              <div className="flex flex-wrap gap-1" aria-label="筛选房间">
                {[{ id: null, name: '全屋' }, ...rooms].map(({ id, name }) => (
                  <button
                    key={id ?? 'all'}
                    type="button"
                    aria-pressed={filterRoomId === id}
                    onClick={() => setFilterRoom(id)}
                    className="glass-choice catalog-filter"
                  >
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-3">
            {visibleGroups.map((group) => (
              <section key={group.id ?? 'unassigned'} aria-label={group.name}>
                <h2 className="px-2 pt-1 pb-1.5 text-sm font-semibold">{group.name}</h2>
                <ul className="space-y-1">{group.devices.map(renderDevice)}</ul>
              </section>
            ))}
            {visibleGroups.length === 0 && <p className="px-2 py-3 text-xs text-(--text-secondary)">暂无匹配的设备</p>}
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {role === 'admin' && (
            <div className="space-y-2 p-3">
              <button
                type="button"
                onClick={onOpenAddType}
                className="glass-btn-primary w-full"
              >
                <Plus size={14} /> 新增设备类型
              </button>
              {rooms.length > 0 && (
                <label className="flex items-center justify-between gap-2 text-xs text-(--text-secondary)">
                  放入房间
                  <select
                    value={filterRoomId ?? rooms[0].id}
                    onChange={(event) => setFilterRoom(Number(event.target.value))}
                    className="glass-field px-2 py-1.5"
                  >
                    {rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-3">
            {types.map((type) => (
              <div key={type.type_code} className="flex items-center justify-between gap-2 px-1 py-2.5">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium">{type.display_name}</div>
                  <div className="text-[10px] tabular-nums text-(--text-secondary)">
                    {type.default_w_cm}×{type.default_h_cm} cm · {type.capabilities.length} 项能力
                  </div>
                </div>
                {role === 'admin' && rooms.length > 0 && type.type_code !== 'robot' && (
                  <button
                    type="button"
                    onClick={() => void addItemToRoom(type.type_code, filterRoomId ?? rooms[0].id)}
                    className="glass-btn-secondary shrink-0"
                  >
                    放入
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </aside>
  )
}
