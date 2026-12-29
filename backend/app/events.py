from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator


class EventBus:
    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[tuple[str, str]]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None

    def _publish_now(self, event_type: str, data: dict[str, Any]) -> None:
        if not self._subscribers:
            return
        payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        for queue in list(self._subscribers):
            if queue.full():
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                queue.put_nowait((event_type, payload))
            except asyncio.QueueFull:
                pass

    def publish(self, event_type: str, data: dict[str, Any]) -> None:
        loop = self._loop
        if loop is None:
            # No subscriber has ever attached, so there is nobody to notify.
            return
        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None
        if running_loop is loop:
            self._publish_now(event_type, data)
            return
        # Called from a worker thread (e.g. to_thread): asyncio queues are not
        # thread-safe, so defer delivery to the loop that owns the subscribers.
        try:
            loop.call_soon_threadsafe(self._publish_now, event_type, data)
        except RuntimeError:
            # Loop already closed during shutdown.
            pass

    async def subscribe(self) -> AsyncIterator[str]:
        self._loop = asyncio.get_running_loop()
        queue: asyncio.Queue[tuple[str, str]] = asyncio.Queue(maxsize=128)
        self._subscribers.add(queue)
        try:
            yield "event: connected\ndata: {\"ok\":true}\n\n"
            while True:
                try:
                    event_type, payload = await asyncio.wait_for(queue.get(), timeout=20.0)
                    yield f"event: {event_type}\ndata: {payload}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            self._subscribers.discard(queue)
