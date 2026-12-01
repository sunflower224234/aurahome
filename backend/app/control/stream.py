from asyncio import Event
from collections.abc import AsyncIterator

from ..data.repository import Row, Store
from .errors import DemoError


def snapshot_required() -> DemoError:
    return DemoError(409, "SNAPSHOT_REQUIRED", "请重新获取状态快照。")


class StreamSignal:
    def __init__(self):
        self.next = Event()

    def notify(self) -> None:
        previous, self.next = self.next, Event()
        previous.set()


class StateStream:
    def __init__(self, store: Store, signal: StreamSignal):
        self.store = store
        self.signal = signal

    async def subscribe(self, cursor: int) -> AsyncIterator[Row]:
        while True:
            wake = self.signal.next
            with self.store.transaction() as repo:
                head = repo.get("stream_head", 1)
                if not head["replay_floor"] <= cursor <= head["seq"]:
                    raise snapshot_required()
                events = repo.events_after(cursor)
            if not events:
                await wake.wait()
            for event in events:
                if event["seq"] != cursor + 1:
                    raise snapshot_required()
                cursor = event["seq"]
                yield {"type": event["type"], "seq": cursor, "ts": event["ts"],
                       "entityId": event["entity_id"], "payload": event["payload"]}
