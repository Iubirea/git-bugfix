"""FastAPI dependency container and error response helpers (Section 16.1)."""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import Request

from harness.services.platform import PlatformServices


@dataclass(slots=True)
class AppStateContainer:
    services: PlatformServices
    session_token: str | None = None


def get_services(request: Request) -> PlatformServices:
    container: AppStateContainer = request.app.state.container
    return container.services
