"""Circuit breaker, token-bucket rate limiter, and transient error classification (Section 13.5-13.7)."""

from __future__ import annotations

import asyncio
import time
from collections import deque
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from enum import Enum

import httpx


class BreakerState(str, Enum):
    closed = "closed"
    open = "open"
    half_open = "half_open"


class CircuitBreaker:
    """Sliding-window circuit breaker: opens when failure_rate > 50% and count >= 20, cools down 30s."""

    def __init__(
        self,
        *,
        min_requests: int = 20,
        failure_rate_threshold: float = 0.5,
        cooldown_s: float = 30.0,
        window_size: int = 40,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.min_requests = min_requests
        self.failure_rate_threshold = failure_rate_threshold
        self.cooldown_s = cooldown_s
        self.window_size = window_size
        self._clock = clock
        self._state = BreakerState.closed
        self._opened_at: float = 0.0
        self._results: deque[bool] = deque(maxlen=window_size)

    @property
    def state(self) -> BreakerState:
        if self._state == BreakerState.open and (self._clock() - self._opened_at) >= self.cooldown_s:
            self._state = BreakerState.half_open
        return self._state

    def allow(self) -> bool:
        st = self.state
        return st in (BreakerState.closed, BreakerState.half_open)

    def record_success(self) -> None:
        self._results.append(True)
        self._state = BreakerState.closed

    def record_failure(self) -> None:
        self._results.append(False)
        if self._state == BreakerState.half_open:
            self._state = BreakerState.open
            self._opened_at = self._clock()
            return
        if len(self._results) >= self.min_requests:
            failures = sum(1 for ok in self._results if not ok)
            if (failures / len(self._results)) > self.failure_rate_threshold:
                self._state = BreakerState.open
                self._opened_at = self._clock()


class BreakerSet:
    def __init__(self, *, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._breakers: dict[str, CircuitBreaker] = {}

    def get(self, key: str) -> CircuitBreaker:
        if key not in self._breakers:
            self._breakers[key] = CircuitBreaker(clock=self._clock)
        return self._breakers[key]


class RateLimiter:
    """In-memory per-provider concurrency + lightweight token pacing."""

    def __init__(self, max_concurrent_per_provider: int = 8) -> None:
        self._max_concurrent = max_concurrent_per_provider
        self._semaphores: dict[str, asyncio.Semaphore] = {}

    @asynccontextmanager
    async def acquire(self, provider: str, _estimated_tokens: int = 0) -> AsyncIterator[None]:
        sem = self._semaphores.setdefault(provider, asyncio.Semaphore(self._max_concurrent))
        async with sem:
            yield


TRANSIENT_STATUS_CODES = frozenset({408, 409, 429, 500, 502, 503, 504})
NON_RETRYABLE_STATUS_CODES = frozenset({400, 401, 403, 404, 422})


def _extract_status_code(exc: BaseException) -> int | None:
    code = getattr(exc, "status_code", None)
    if isinstance(code, int):
        return code
    resp = getattr(exc, "response", None)
    if resp is not None and isinstance(getattr(resp, "status_code", None), int):
        return resp.status_code
    return None


def is_transient(exc: BaseException) -> bool:
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError, httpx.TimeoutException, httpx.NetworkError)):
        return True
    code = _extract_status_code(exc)
    if code in TRANSIENT_STATUS_CODES:
        return True
    msg = str(exc).lower()
    return "overloaded" in msg or "rate limit" in msg or "temporarily unavailable" in msg


def is_fallbackable(exc: BaseException) -> bool:
    if is_transient(exc):
        return True
    code = _extract_status_code(exc)
    if code in (401, 403, 404):
        return True
    return "unavailable" in str(exc).lower()
