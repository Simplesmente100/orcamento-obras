"""Fixtures compartilhadas da suíte pytest do backend."""
from __future__ import annotations

import pytest


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line(
        "markers",
        "no_auto_create: desabilita ORCAOBRAS_AUTO_CREATE_TABLES=1 para validar Alembic como fonte única de verdade.",
    )


@pytest.fixture(autouse=True)
def _enable_auto_create_for_legacy_unit_tests(monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest):
    """Habilita ORCAOBRAS_AUTO_CREATE_TABLES=1 apenas nos testes unitários legados que usam SQLite :memory: sem Alembic."""
    if request.node.get_closest_marker("no_auto_create"):
        monkeypatch.setenv("ORCAOBRAS_AUTO_CREATE_TABLES", "0")
    else:
        monkeypatch.setenv("ORCAOBRAS_AUTO_CREATE_TABLES", "1")
