from math import ceil, floor

from ..data.repository import Repository, Row
from .contracts import ComfortParams


def comfort(
    repo: Repository, other: Row, device: Row, readings: dict[str, object], raw_params: Row,
) -> tuple[list[tuple[str, object]], str, Row]:
    params = ComfortParams(**raw_params)
    season = other["season"]
    inputs = {"season": season, "outdoor_temp": other["outdoor_temp"],
              "temperature": readings.get("temperature"), "humidity": readings.get("humidity")}
    if season == "spring_autumn":
        return [], "春秋季建议自然通风。", inputs
    missing = [metric for metric in ("temperature", "humidity") if metric not in readings]
    if missing:
        return [], f"传感器读数缺失或已过期，跳过温控（{', '.join(missing)}）。", inputs
    indoor, humidity, outdoor = readings["temperature"], readings["humidity"], other["outdoor_temp"]
    summer = season == "summer"
    mode = "cool" if summer else "heat"
    label = "夏季制冷" if summer else "冬季制热"
    base, indoor_ref, outdoor_ref, low, high = (
        (params.summer_base, params.summer_indoor_reference, params.summer_outdoor_reference, 24, 28)
        if summer else (params.winter_base, params.winter_indoor_reference, params.winter_outdoor_reference, 18, 22)
    )
    humid = summer and humidity > params.humidity_threshold
    if humid and params.high_humidity_action == "dry":
        return [("mode", "dry"), ("power", True)], (
            f"夏季室内湿度 {humidity:g}%RH 超过 {params.humidity_threshold:g}%RH，按配置开启除湿。"
        ), {**inputs, "mode": "dry"}
    correction = -params.humidity_adjustment if humid else 0
    candidate = base + params.outdoor_coefficient * (outdoor - outdoor_ref)
    candidate += params.indoor_coefficient * (indoor - indoor_ref) + correction
    spec = repo.list("capability_spec", type_code=device["type_code"], cap_key="target_temp")[0]
    bounds = spec["range_or_enum"]
    if bounds is not None:
        low, high = max(low, bounds["min"]), min(high, bounds["max"])
    if low > high:
        return [], f"{label}舒适区与设备设温范围无交集。", inputs
    step = (bounds.get("step") if bounds is not None else None)
    if step is None and spec["data_type"] == "integer":
        step = 1
    if step is None:
        target = max(low, min(high, candidate))
    else:
        origin = bounds["min"] if bounds is not None and bounds.get("step") is not None else 0
        first, last = ceil((low - origin) / step - 1e-8), floor((high - origin) / step + 1e-8)
        if first > last:
            return [], f"{label}舒适区内没有设备可设温度。", inputs
        target = round(origin + step * max(first, min(last, round((candidate - origin) / step))), 8)
    if spec["data_type"] == "integer":
        target = int(target)
    lower, upper = target - 0.5, target + 0.5
    state = device["current_state"]
    in_band = lower < indoor < upper
    if in_band:
        power = state["power"]
        decision = "处于滞回区间，维持上次开启状态" if power else "处于滞回区间，维持上次待机状态"
    else:
        power = indoor >= upper if summer else indoor <= lower
        decision = "达到启动阈值，开启" if power else "达到待机阈值，关闭"
    explanation = (
        f"{label}，室内 {indoor:g}℃、室外 {outdoor:g}℃、湿度 {humidity:g}%RH，"
        f"目标 {target:g}℃（湿度修正 {correction:g}℃），1℃ 滞回区间 [{lower:g}, {upper:g}]℃。{decision}。"
    )
    return [("mode", mode), ("target_temp", target), ("power", power)], explanation, {
        **inputs, "mode": mode, "candidate": round(candidate, 4), "target_temp": target,
        "lower": lower, "upper": upper, "power": power, "humidityCorrection": correction,
    }
