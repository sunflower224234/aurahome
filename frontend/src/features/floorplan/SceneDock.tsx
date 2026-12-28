import { BrushCleaning, Footprints, Home, MoonStar, Route } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { triggerP3RSparks, triggerP3RTransition } from '../../utils/p3rMotion'
import { playP3RBladeTick } from '../../utils/sound'
import { SCENE_NAMES } from '../../utils/sceneShortcuts'

const SCENE_BUTTONS = [
  { key: 'home', label: '回家', en: 'WELCOME HOME', Icon: Home },
  { key: 'away', label: '离家', en: 'AWAY MODE', Icon: Footprints },
  { key: 'sleep', label: '睡眠', en: 'SLEEP MODE', Icon: MoonStar },
] as const

export function SceneDock({ hasOverlay, showOverlay, robotRunning }: { hasOverlay: boolean; showOverlay: boolean; robotRunning: boolean }) {
  const role = useSmartHomeStore((s) => s.role)
  const scenes = useSmartHomeStore((s) => s.scenes)
  const houseMode = useSmartHomeStore((s) => s.houseMode)
  const floorplan = useSmartHomeStore((s) => s.floorplan)
  const devices = useSmartHomeStore((s) => s.devices)
  const robotStarting = useSmartHomeStore((s) => s.robotStarting)
  const {
    setShowRobotOverlay, triggerScene, startRobotClean, stopRobotClean, setRightTab,
  } = useSmartHomeStore.getState()
  const robot = Object.values(devices).find((device) => device.type_code === 'robot')
  if (role === 'guest') return null

  return (
    <nav className="scene-dock" aria-label="快捷控制">
      {SCENE_BUTTONS.map(({ key, label, en, Icon }) => {
        const scene = scenes.find((item) => item.enabled && item.name === SCENE_NAMES[key])
        return (
          <button
            key={key}
            type="button"
            aria-pressed={houseMode === SCENE_NAMES[key]}
            disabled={!scene}
            onClick={(event) => {
              if (!scene) return
              triggerP3RSparks(event.clientX, event.clientY)
              triggerP3RTransition('glass-shatter', en, label)
              void triggerScene(scene.id)
            }}
          >
            <Icon size={18} aria-hidden="true" />
            {label}
          </button>
        )
      })}
      <button
        type="button"
        aria-pressed={robotRunning}
        disabled={!robot || !floorplan || robotStarting}
        title={robotRunning ? '停止清扫' : '启动全屋清扫'}
        onClick={(event) => {
          triggerP3RSparks(event.clientX, event.clientY)
          setRightTab('robot')
          if (robotRunning) {
            triggerP3RTransition('slash-ribbon', 'STOP SWEEP')
            void stopRobotClean()
          } else {
            triggerP3RTransition('glass-shatter', 'CLEAN SWEEP', '全屋清扫')
            void startRobotClean(true)
          }
        }}
      >
        <BrushCleaning size={18} aria-hidden="true" />
        {robotStarting ? '启动中' : robotRunning ? '停止' : '清扫'}
      </button>
      <button
        type="button"
        aria-pressed={showOverlay}
        disabled={!hasOverlay}
        title={hasOverlay ? '显示或隐藏清扫轨迹' : '规划或启动清扫后可查看轨迹'}
        onClick={() => {
          playP3RBladeTick()
          setShowRobotOverlay(!showOverlay)
        }}
      >
        <Route size={18} aria-hidden="true" />
        轨迹
      </button>
    </nav>
  )
}
