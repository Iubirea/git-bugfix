"""Structured logging and local-only OpenAI Agents SDK tracing processor (Section 20)."""

from __future__ import annotations

import logging
from typing import Any

import structlog

from harness.workspace.sandbox import redact_secrets


class HarnessLocalTraceProcessor:
    """Replaces OpenAI Agents SDK's default cloud exporter so private source code never leaves the host."""

    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []
        self._logger = structlog.get_logger("harness.trace")

    def on_trace_start(self, trace: Any) -> None:
        self._logger.debug("trace.start", trace_id=getattr(trace, "trace_id", ""))

    def on_trace_end(self, trace: Any) -> None:
        self._logger.debug("trace.end", trace_id=getattr(trace, "trace_id", ""))

    def on_span_start(self, span: Any) -> None:
        self._logger.debug("span.start", span_id=getattr(span, "span_id", ""))

    def on_span_end(self, span: Any) -> None:
        data = getattr(span, "span_data", None)
        entry = {
            "span_id": getattr(span, "span_id", ""),
            "trace_id": getattr(span, "trace_id", ""),
            "type": type(data).__name__ if data is not None else "unknown",
            "summary": redact_secrets(str(data)[:400]) if data is not None else "",
        }
        self.events.append(entry)
        if len(self.events) > 2000:
            self.events = self.events[-1000:]

    def shutdown(self) -> None:
        pass

    def force_flush(self) -> None:
        pass


_LOCAL_TRACE_PROCESSOR = HarnessLocalTraceProcessor()


def configure_observability(disable_vendor_cloud_tracing: bool = True) -> HarnessLocalTraceProcessor:
    """Configure structlog JSON logging and disable OpenAI Agents SDK cloud tracing."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso"),
            structlog.processors.JSONRenderer(),
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        cache_logger_on_first_use=True,
    )
    if disable_vendor_cloud_tracing:
        try:
            from agents.tracing import set_trace_processors

            set_trace_processors([_LOCAL_TRACE_PROCESSOR])
        except Exception:
            pass
    return _LOCAL_TRACE_PROCESSOR
