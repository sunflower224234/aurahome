from collections.abc import Iterable

from ..data.repository import Repository, Row, timestamp
from ..device.robot import STEP_COST, move_battery, step_pose
from ..device.simulators import EnvironmentSimulator
from .commands import CommandControl


def env_payload(sample: Row) -> Row:
    return {
        "sensorId": sample["sensor_id"], "roomId": sample["room_id"], "metric": sample["metric"],
        "value": sample["value"], "unit": sample["unit"], "quality": sample["quality"],
        "sampledAt": sample["sampled_at"],
    }


class TelemetryControl:
    @staticmethod
    def travel_cost(steps: int) -> float:
        return round(STEP_COST * steps, 2)

    @staticmethod
    def valid_sensor_value(metric: str, value: object) -> bool:
        return EnvironmentSimulator.valid_value(metric, value)

    @staticmethod
    def sample(repo: Repository, sensors: Row, selected: Iterable[str]) -> list[Row]:
        now = timestamp()
        batch = []
        for sensor_id in selected:
            sample = repo.add(
                "env_sample", sensor_id=sensor_id, sampled_at=now, **EnvironmentSimulator.sample(sensors[sensor_id]),
            )
            repo.emit("env_sample", sensor_id, env_payload(sample), now)
            batch.append(sample)
        return batch

    @staticmethod
    def pose(
        repo: Repository, task: Row, cell: list[int], state: str, *,
        covered: list[int] | None = None, initial_battery: float = 100,
    ) -> Row:
        track = task["track"]
        previous = track["pose"] if track else None
        battery = initial_battery
        if previous is not None:
            size = task["plan"]["grid"]["cellSizeCm"]
            previous_cell = [int(previous["y"] // size), int(previous["x"] // size)]
            battery = move_battery(previous["battery"], cell != previous_cell, state)
        pose = step_pose(task["plan"], previous, cell, state, battery, covered)
        cleaned = track["cleanedCells"] if track else []
        trace = track["trace"] if track else []
        if covered is not None:
            cleaned = [*cleaned, covered]
        track = {"pose": pose, "cleanedCells": cleaned, "trace": [*trace, [pose["x"], pose["y"]]]}
        now = timestamp()
        repo.update("robot_task", task["task_id"], status=state, track=track, plan={**task["plan"], "lastPoseAt": now})
        device = repo.get("device_instance", task["robot_id"])
        if pose["battery"] != device["current_state"]["battery"]:
            updated = repo.update("device_instance", task["robot_id"], updated_at=now,
                                  current_state={**device["current_state"], "battery": pose["battery"]})
            CommandControl.publish_device(repo, updated)
        repo.emit("robot_pose", task["robot_id"], pose, now)
        return track
