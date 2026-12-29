"""Testes da Seção 7.6 — Proxy autenticado OpenRouter (:free), filtro de tema, fallback e rate limit."""
from __future__ import annotations

from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.routers import assistant as assistant_router
from tests.helpers import make_register_payload
from worker.seed_cloud_bases import seed_cloud_bases


def _make_client(
    tmp_path: Path,
    openrouter_api_key: str | None = None,
    assistant_rate_limit_per_min: int = 10,
) -> TestClient:
    bases_dir = tmp_path / "bases"
    seed_cloud_bases(bases_dir)
    settings = Settings(
        database_url=f"sqlite:///{tmp_path / 'assistant.db'}",
        bases_dir=bases_dir,
        bases_pg_url=None,
        public_bases=False,
        jwt_secret="section7-assistant-secret-key-32bytes!",
        jwt_access_ttl_seconds=900,
        jwt_refresh_ttl_seconds=86400 * 7,
        cors_origins=["https://simplesmente100.github.io", "http://localhost:5173"],
        auth_rate_limit_per_min=200,
        asaas_api_key=None,
        asaas_api_url="https://api.asaas.com/v3",
        asaas_webhook_token="test-asaas",
        stripe_secret_key=None,
        stripe_webhook_secret="whsec_test",
        app_base_url="https://simplesmente100.github.io/orcamento-obras",
        media_local_dir=tmp_path / "media",
        email_provider="dev",
        orcaobras_env="dev",
        auto_create_tables=True,
        subscription_grace_days=7,
        openrouter_api_key=openrouter_api_key,
        openrouter_model="meta-llama/llama-3.3-70b-instruct:free",
        openrouter_fallback_model="google/gemma-3-27b-it:free",
        assistant_rate_limit_per_min=assistant_rate_limit_per_min,
    )
    return TestClient(create_app(settings))


def _auth(client: TestClient, email: str, seed: int) -> dict[str, str]:
    payload = make_register_payload(email=email, org_name="Construtora Teste", seed=seed)
    res = client.post("/api/v1/auth/register", json=payload)
    assert res.status_code == 201, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_assistant_requires_auth(tmp_path: Path):
    client = _make_client(tmp_path)
    res = client.post("/api/v1/assistant/chat", json={"questions": ["Qual o BDI?"]})
    assert res.status_code == 401


def test_assistant_unconfigured_returns_503(tmp_path: Path):
    client = _make_client(tmp_path, openrouter_api_key=None)
    headers = _auth(client, "assist1@gmail.com", 701)

    st = client.get("/api/v1/assistant/status", headers=headers)
    assert st.status_code == 200
    assert st.json()["configured"] is False

    res = client.post(
        "/api/v1/assistant/chat",
        headers=headers,
        json={"questions": ["Qual composição SINAPI de alvenaria?"]},
    )
    assert res.status_code == 503
    assert res.json()["detail"]["code"] == "ASSISTANT_NOT_CONFIGURED"


def test_assistant_refuses_off_topic_without_calling_openrouter(tmp_path: Path, monkeypatch):
    client = _make_client(tmp_path, openrouter_api_key="sk-or-test-key")
    headers = _auth(client, "assist2@gmail.com", 702)
    called = False

    def _boom(*args, **kwargs):
        nonlocal called
        called = True
        raise AssertionError("Não deveria chamar OpenRouter para pergunta fora do tema")

    monkeypatch.setattr(assistant_router, "_call_openrouter", _boom)

    res = client.post(
        "/api/v1/assistant/chat",
        headers=headers,
        json={"questions": ["Me dê uma receita de bolo de chocolate com cobertura"]},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["off_topic_refused"] is True
    assert body["provider"] == "topic_guard"
    assert called is False


def test_assistant_calls_openrouter_with_headers_and_grouped_questions(tmp_path: Path, monkeypatch):
    client = _make_client(tmp_path, openrouter_api_key="sk-or-test-key")
    headers = _auth(client, "assist3@gmail.com", 703)
    captured: dict[str, object] = {}

    class _FakeResp:
        status_code = 200
        text = ""

        def json(self):
            return {
                "model": "meta-llama/llama-3.3-70b-instruct:free",
                "choices": [{"message": {"content": "1. Composição SINAPI 87519.\n2. BDI TCU 2622/2013."}}],
            }

    class _FakeClient:
        def __init__(self, timeout=None):
            captured["timeout"] = timeout

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, headers=None, json=None):
            captured["url"] = url
            captured["headers"] = headers
            captured["json"] = json
            return _FakeResp()

    monkeypatch.setattr(httpx, "Client", _FakeClient)

    res = client.post(
        "/api/v1/assistant/chat",
        headers=headers,
        json={
            "questions": ["Qual composição de alvenaria?", "Como calcular BDI?"],
            "task_type": "chat",
            "context_snippets": [{"source": "SINAPI CE", "code": "87519", "content": "Alvenaria 14cm R$ 89,50/m²"}],
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["provider"] == "openrouter"
    assert body["question_count"] == 2
    assert "87519" in body["answer"]
    assert captured["headers"]["X-Title"] == "OrçaObras Pro"
    assert "HTTP-Referer" in captured["headers"]
    assert captured["json"]["model"].endswith(":free")
    assert captured["json"]["messages"][0]["role"] == "system"
    assert "1. Qual composição de alvenaria?" in captured["json"]["messages"][1]["content"]
    assert "2. Como calcular BDI?" in captured["json"]["messages"][1]["content"]


def test_assistant_fallback_on_429_and_rate_limit(tmp_path: Path, monkeypatch):
    client = _make_client(tmp_path, openrouter_api_key="sk-or-test-key", assistant_rate_limit_per_min=2)
    headers = _auth(client, "assist4@gmail.com", 704)
    models_called: list[str] = []

    def _fake_call(settings, model, user_message):
        models_called.append(model)
        if len(models_called) == 1:
            return 429, None, "rate limited"
        return 200, {"model": model, "choices": [{"message": {"content": "Resposta pelo fallback SINAPI 87519"}}]}, ""

    monkeypatch.setattr(assistant_router, "_call_openrouter", _fake_call)

    r1 = client.post("/api/v1/assistant/chat", headers=headers, json={"questions": ["Explique SINAPI 87519"]})
    assert r1.status_code == 200
    assert len(models_called) == 2
    assert models_called[1].endswith(":free")

    r2 = client.post("/api/v1/assistant/chat", headers=headers, json={"questions": ["Explique BDI"]})
    assert r2.status_code == 200

    # 3rd request within 1 min hits assistant_rate_limit_per_min=2
    r3 = client.post("/api/v1/assistant/chat", headers=headers, json={"questions": ["Explique cronograma"]})
    assert r3.status_code == 429