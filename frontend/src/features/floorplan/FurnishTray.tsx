import { useState, type CSSProperties } from 'react'
import { AirVent, Armchair, BedDouble, Blinds, Cpu, Droplets, Lamp, Plus, Sofa, Table2 } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { Room } from '../../types/smarthome'
import { triggerP3RSparks } from '../../utils/p3rMotion'
import { playP3RBladeTick } from '../../utils/sound'

import { HomeSetup } from './HomeSetup'
import { FURNITURE_MIME } from './furnitureGeometry'

const furnitureIcons = { sofa: Sofa, bed: BedDouble, table: Table2, lamp: Lamp, ac: AirVent, curtain: Blinds, humidifier: Droplets }
const thumbnails: Record<string, string> = {
  lamp: 'lamp', ac: 'ac', sofa: 'sofa', bed: 'bed', table: 'coffee_table',
}
const categoryIcons = { furniture: Armchair, lighting: Lamp, appliance: Cpu, sensor: Cpu }

interface Props {
  rooms: Room[]
  disabled: boolean
  onOpenAddType: () => void
}

export function FurnishTray({ rooms, disabled, onOpenAddType }: Props) {
  const types = useSmartHomeStore((s) => s.types)
  const roomId = useSmartHomeStore((s) => s.viewTarget)
  const { addItemToRoom, focusView } = useSmartHomeStore.getState()
  const [panel, setPanel] = useState<'room' | 'smart' | null>(null)
  const room = rooms.find((item) => item.id === roomId) ?? rooms[0]

  return (
    <section className="island furnish-tray p3-tray-enter" aria-label="家具托盘">
      <div className="furnish-tray-header">
        <div className="furnish-rooms" role="group" aria-label="目标房间">
          {rooms.map((item) => (
            <button
              key={item.id}
              type="button"
              className="glass-choice"
              aria-pressed={room?.id === item.id}
              onClick={() => {
                playP3RBladeTick()
                focusView(item.id)
              }}
            >
              {item.name}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <button type="button" className="glass-btn-secondary furnish-add-type" disabled={!room || disabled} onClick={() => setPanel('room')}>房间设置</button>
          <button type="button" className="glass-btn-primary furnish-add-type" disabled={!room || disabled} onClick={() => setPanel('smart')}>智能布置</button>
          <button type="button" className="glass-btn-secondary furnish-add-type" onClick={onOpenAddType} disabled={disabled}>
            <Plus size={14} aria-hidden="true" /> 新增类型
          </button>
        </div>
      </div>
      {panel && room && <HomeSetup room={room} panel={panel} close={() => setPanel(null)} />}
      <ul className="furnish-strip" aria-label="家具列表">
        {types.filter((type) => type.type_code !== 'robot').map((type, idx) => {
          const Icon = furnitureIcons[type.type_code as keyof typeof furnitureIcons]
            ?? categoryIcons[type.category as keyof typeof categoryIcons]
            ?? Armchair
          const canPlace = Boolean(room) && !disabled
          return (
            <li key={type.type_code} className="p3-stagger-item" style={{ '--stagger': Math.min(idx, 8) } as CSSProperties}>
              <button
                type="button"
                className="glass-card furnish-card"
                disabled={!canPlace}
                draggable={canPlace}
                aria-label={`放入${type.display_name}`}
                onDragStart={(event) => {
                  event.dataTransfer.setData(FURNITURE_MIME, type.type_code)
                  event.dataTransfer.setData('text/plain', type.type_code)
                  event.dataTransfer.effectAllowed = 'copy'
                }}
                onClick={(event) => {
                  if (!room) return
                  triggerP3RSparks(event.clientX, event.clientY)
                  void addItemToRoom(type.type_code, room.id)
                }}
              >
                <span className="device-medallion" data-category={type.category}>
                  {type.icon_url || <Icon size={20} aria-hidden="true" />}
                </span>
                {thumbnails[type.type_code] && <img src={'/assets/' + thumbnails[type.type_code] + '.png'} alt="" draggable={false} />}
                <strong title={type.display_name}>{type.display_name}</strong>
                <span className="furnish-size">{type.default_w_cm}×{type.default_h_cm}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
