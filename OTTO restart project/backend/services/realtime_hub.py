"""In-process account-scoped real-time SSE event hub for OttoRestart."""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import AsyncIterator
from typing import Any

VALID_ACCOUNTS = frozenset({"JV", "XL"})
DEFAULT_HEARTBEAT_SECONDS = 25.0
MAX_QUEUE_SIZE = 256


class RealtimeEventHub:
    """Account-scoped pub/sub hub bridging sync/async endpoints to SSE clients."""

    def __init__(self, *, heartbeat_seconds: float = DEFAULT_HEARTBEAT_SECONDS) -> None:
        self._lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._subscribers: dict[str, set[asyncio.Queue[tuple[str, dict[str, Any]]]]] = {
            "JV": set(),
            "XL": set(),
        }
        self._heartbeat_seconds = heartbeat_seconds

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        with self._lock:
            self._loop = loop

    def subscriber_count(self, account: str | None = None) -> int:
        with self._lock:
            if account is None:
                return sum(len(qset) for qset in self._subscribers.values())
            key = str(account or "").strip().upper()
            return len(self._subscribers.get(key, ()))

    def _enqueue(
        self,
        queues: tuple[asyncio.Queue[tuple[str, dict[str, Any]]], ...],
        event_type: str,
        payload: dict[str, Any],
    ) -> None:
        for queue in queues:
            try:
                queue.put_nowait((event_type, payload))
            except asyncio.QueueFull:
                # Drop oldest event so slow clients never block the server.
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
                try:
                    queue.put_nowait((event_type, payload))
                except asyncio.QueueFull:
                    pass

    def publish(self, account: str, event_type: str, payload: dict[str, Any]) -> int:
        """Broadcast an event to all subscribers of ``account``; safe from sync threads."""
        key = str(account or "").strip().upper()
        if key not in VALID_ACCOUNTS:
            return 0
        with self._lock:
            queues = tuple(self._subscribers.get(key, ()))
            loop = self._loop
        if not queues:
            return 0
        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None

        if running_loop is not None and (loop is None or running_loop is loop):
            self._enqueue(queues, event_type, payload)
        elif loop is not None and not loop.is_closed():
            loop.call_soon_threadsafe(self._enqueue, queues, event_type, payload)
        else:
            self._enqueue(queues, event_type, payload)
        return len(queues)

    async def subscribe(self, account: str) -> AsyncIterator[str]:
        """Yield SSE-formatted frames for ``account`` with periodic keepalive comments."""
        key = str(account or "").strip().upper()
        if key not in VALID_ACCOUNTS:
            raise ValueError("Account must be JV or XL.")
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[tuple[str, dict[str, Any]]] = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)
        with self._lock:
            if self._loop is None or self._loop.is_closed():
                self._loop = loop
            self._subscribers.setdefault(key, set()).add(queue)
        try:
            yield f"event: connected\ndata: {json.dumps({'account': key}, separators=(',', ':'))}\n\n"
            while True:
                try:
                    event_type, payload = await asyncio.wait_for(
                        queue.get(), timeout=self._heartbeat_seconds
                    )
                    encoded = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
                    yield f"event: {event_type}\ndata: {encoded}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            with self._lock:
                self._subscribers.get(key, set()).discard(queue)


REALTIME_HUB = RealtimeEventHub()
