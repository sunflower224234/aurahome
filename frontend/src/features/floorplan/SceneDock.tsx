import { BrushCleaning, Footprints, Home, MoonStar, Route } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { SCENE_NAMES } from '../../utils/sceneShortcuts'

const SCENE_BUTTONS = [
  { key: 'home', label: '回家', Icon: Home },
  { key: 'away', label: '离家', Icon: Footprints },
  { key: 'sleep', label: '睡眠', Icon: MoonStar },
] as const

export function SceneDock({ hasOverlay, showOverlay }: { hasOverlay: boolean; showOverlay: boolean }) {
  const {
    role, scenes, lastSceneKey, floorplan, devices, robotTracks, robotStarting,
    setShowRobotOverlay, triggerScene, startRobotClean, stopRobotClean, setRightTab,
  } = useSmartHomeStore()
  const robot = Object.values(devices).find((device) => device.type_code === 'robot')
  const pose = robot && robotTracks[robot.deviceId]?.pose
  const robotActive = pose?.floorPlanId === floorplan?.id && pose?.plan_revision === floorplan?.plan_revision
    && (pose?.state === 'cleaning' || pose?.state === 'returning' || pose?.state === 'charging')
  if (role === 'guest') return null

  return (
    <nav className="scene-dock" aria-label="快捷控制">
      {SCENE_BUTTONS.map(({ key, label, Icon }) => {
        const scene = scenes.find((item) => item.enabled && item.name === SCENE_NAMES[key])
        return (
          <button
            key={key}
            type="button"
            aria-pressed={lastSceneKey === key}
            disabled={!scene}
            onClick={() => {
              if (scene) void triggerScene(scene.id)
            }}
          >
            <Icon size={19} aria-hidden="true" />
            {label}
          </button>
        )
      })}
      <button
        type="button"
        aria-pressed={robotActive}
        disabled={!robot || !floorplan || robotStarting}
        title={robotActive ? '停止清扫' : '启动全屋清扫'}
        onClick={() => {
          setRightTab('robot')
          if (robotActive) void stopRobotClean()
          else void startRobotClean(true)
        }}
      >
        <BrushCleaning size={19} aria-hidden="true" />
        {robotStarting ? '启动中' : robotActive ? '停止' : '清扫'}
      </button>
      <button
        type="button"
        aria-pressed={showOverlay}
        disabled={!hasOverlay}
        title={hasOverlay ? '显示或隐藏清扫轨迹' : '规划或启动清扫后可查看轨迹'}
        onClick={() => setShowRobotOverlay(!showOverlay)}
      >
        <Route size={19} aria-hidden="true" />
        轨迹
      </button>
    </nav>
  )
}
