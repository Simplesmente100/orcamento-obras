"""Cenário de carga Locust equivalente ao k6_smoke.js (Sprint B3 #23).

Uso:
    locust -f backend/loadtests/locustfile.py --host=http://127.0.0.1:8000
"""
from __future__ import annotations

import os
from locust import HttpUser, between, task


class OrcaObrasUser(HttpUser):
    wait_time = between(0.5, 1.5)
    token: str = ""

    def on_start(self) -> None:
        email = os.environ.get("TEST_EMAIL", "loadtest@orcaobras.pro")
        password = os.environ.get("TEST_PASSWORD", "LoadTest#2026!")

        # Registra (ignora 409 se já cadastrado)
        self.client.post(
            "/api/v1/auth/register",
            json={
                "email": email,
                "password": password,
                "full_name": "Load Test User",
                "organization_name": "LoadTest Engenharia",
            },
            name="/api/v1/auth/register",
        )
        resp = self.client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": password},
            name="/api/v1/auth/login",
        )
        if resp.status_code == 200:
            self.token = resp.json().get("access_token", "")

    @property
    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token}"} if self.token else {}

    @task(2)
    def healthz(self) -> None:
        self.client.get("/healthz", name="/healthz")

    @task(3)
    def list_budgets(self) -> None:
        self.client.get("/api/v1/budgets?limit=20", headers=self._headers, name="/api/v1/budgets")

    @task(3)
    def search_sinapi(self) -> None:
        with self.client.get(
            "/api/bases/sinapi/items?q=concreto&limit=20",
            headers=self._headers,
            name="/api/bases/sinapi/items",
            catch_response=True,
        ) as resp:
            if resp.status_code in (200, 404):
                resp.success()
