"""Proxy autenticado para Assistente Inteligente via OpenRouter (:free) — Seção 7.6."""
from __future__ import annotations

import unicodedata
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field

from ..config import Settings
from ..deps import AuthContext, get_current_context, get_settings

router = APIRouter(prefix="/api/v1/assistant", tags=["assistant"])

MAX_CONTEXT_CHARS = 18_000

STRICT_SYSTEM_PROMPT = (
    "Você é o Assistente Técnico do OrçaObras Pro, especialista exclusivamente em orçamento de obras, "
    "engenharia de custos, bases oficiais (SINAPI, SEINFRA, SICRO, ORSE), composições (CPU), insumos, "
    "BDI (TCU 2622/2013), encargos sociais, cronograma físico-financeiro (MS Project/Gantt/Curva S), "
    "medições, diário de obras (RDO), auditoria de orçamentos, quantitativos BIM/IFC e CAD/DXF, "
    "memoriais descritivos e uso da plataforma OrçaObras Pro.\n"
    "REGRAS OBRIGATÓRIAS:\n"
    "1. Responda sempre em português do Brasil (pt-BR), de forma objetiva, técnica e clara.\n"
    "2. Recuse educadamente qualquer pergunta fora do tema de engenharia de custos, obras e uso do OrçaObras Pro.\n"
    "3. NUNCA invente códigos, composições, insumos, coeficientes ou preços. Use APENAS os dados "
    "fornecidos no contexto recuperado das bases importadas, do orçamento ativo e dos documentos do usuário.\n"
    "4. Cite sempre o código exato e a fonte/base dos dados utilizados (ex.: SINAPI 87519). "
    "Se a informação não constar no contexto fornecido, diga explicitamente que não encontrou nas bases/documentos importados.\n"
    "5. Quando houver múltiplas perguntas numeradas, responda a cada uma de forma organizada na mesma ordem."
)

OFF_TOPIC_REFUSAL = (
    "Desculpe, sou o assistente técnico do OrçaObras Pro e respondo apenas sobre orçamento de obras, "
    "bases de custos (SINAPI, SEINFRA, SICRO, ORSE), composições, insumos, BDI, encargos, cronograma, "
    "medições, diário de obras (RDO), auditoria, quantitativos BIM/CAD, memoriais e uso do sistema. "
    "Reformule sua dúvida dentro desses temas para que eu possa ajudar."
)

ON_TOPIC_KEYWORDS = (
    "orcamento", "obra", "obras", "sinapi", "seinfra", "sicro", "orse", "composicao", "composicoes",
    "cpu", "insumo", "insumos", "bdi", "encargo", "encargos", "cronograma", "gantt", "curva s",
    "curva abc", "medicao", "medicoes", "boletim", "rdo", "diario", "auditoria", "integridade",
    "bim", "ifc", "cad", "dxf", "quantitativo", "quantitativos", "planilha", "eap", "wbs",
    "memorial", "licitacao", "caixa", "14.133", "14133", "tcu", "crea", "cau", "art", "rrt",
    "cub", "evm", "compra", "cotacao", "fornecedor", "aditivo", "proposta", "preco", "precos",
    "custo", "custos", "coeficiente", "unidade", "m2", "m3", "orcaobras", "base", "bases",
    "referencia", "codigo", "codigos", "servico", "servicos", "etapa", "etapas", "item", "itens",
    "alvenaria", "parede", "bloco", "tijolo", "concreto", "fck", "cimento", "areia", "brita",
    "argamassa", "chapisco", "emboco", "reboco", "revestimento", "piso", "ceramica", "porcelanato",
    "pintura", "tinta", "acrilica", "fundacao", "sapata", "estaca", "baldrame", "laje", "pilar",
    "viga", "forma", "armadura", "aco", "vergalhao", "escoramento", "telhado", "cobertura",
    "hidraulica", "tubo", "pvc", "esgoto", "eletrica", "cabo", "fio", "disjuntor", "esquadria",
    "porta", "janela", "impermeabilizacao", "terraplenagem", "drenagem", "pavimentacao",
    "escavacao", "demolicao", "instalacao", "equipamento", "mao de obra", "pedreiro", "servente",
    "betoneira", "norma", "nbr", "documento", "sync", "sincronizacao", "backup", "exportar",
    "excel", "pdf", "comparar", "comparador", "desvio", "inconsistencia", "semelhante", "explicar",
)

OFF_TOPIC_PATTERNS = (
    "receita de bolo", "receita culinaria", "futebol", "placar do jogo", "horoscopo",
    "astrologia", "signo", "piada", "poema de amor", "namoro", "fofoca", "dieta para emagrecer",
    "criptomoeda", "bitcoin", "filme", "serie da netflix", "novela", "eleicao", "partido politico",
)


def _norm(text: str) -> str:
    return unicodedata.normalize("NFD", text).encode("ascii", "ignore").decode("ascii").lower().strip()


def is_on_topic(questions: list[str], task_type: str) -> bool:
    """Pré-checagem leve de tema no backend para economizar cota gratuita do OpenRouter."""
    if task_type in ("search", "similar", "explain", "audit", "memorial", "documents"):
        return True
    combined = _norm(" ".join(questions))
    if not combined:
        return False
    has_off_topic = any(pat in combined for pat in OFF_TOPIC_PATTERNS)
    strong_domain = any(kw in combined for kw in ("orcamento", "sinapi", "seinfra", "sicro", "orse", "orcaobras", "bdi", "composicao", "cronograma", "medicao", "rdo", "ifc", "dxf"))
    if has_off_topic and not strong_domain:
        return False
    has_on_topic = any(kw in combined for kw in ON_TOPIC_KEYWORDS)
    # Aceita perguntas que mencionam números de código (ex.: 87519) ou termos de engenharia/sistema
    if has_on_topic:
        return True
    return any(tok.isdigit() and len(tok) >= 4 for tok in combined.split())


class AssistantContextSnippet(BaseModel):
    source: str = Field(..., min_length=1, max_length=120)
    code: str | None = Field(default=None, max_length=60)
    title: str | None = Field(default=None, max_length=200)
    content: str = Field(..., min_length=1, max_length=2500)


class AssistantChatRequest(BaseModel):
    questions: list[str] = Field(..., min_length=1, max_length=15)
    task_type: Literal["chat", "search", "similar", "explain", "audit", "memorial", "documents"] = "chat"
    context_snippets: list[AssistantContextSnippet] = Field(default_factory=list, max_length=25)
    budget_summary: str | None = Field(default=None, max_length=3000)


class AssistantChatResponse(BaseModel):
    answer: str
    model: str
    provider: str
    off_topic_refused: bool = False
    question_count: int = 1


def _build_user_message(payload: AssistantChatRequest) -> str:
    parts: list[str] = []
    if payload.budget_summary:
        parts.append("RESUMO DO ORÇAMENTO ATIVO:\n" + payload.budget_summary.strip())
    if payload.context_snippets:
        ctx_lines: list[str] = []
        used = 0
        for idx, sn in enumerate(payload.context_snippets, start=1):
            header = f"[{idx}] Fonte: {sn.source}"
            if sn.code:
                header += f" | Código: {sn.code}"
            if sn.title:
                header += f" | {sn.title}"
            block = f"{header}\n{sn.content.strip()}"
            if used + len(block) > MAX_CONTEXT_CHARS:
                break
            ctx_lines.append(block)
            used += len(block)
        if ctx_lines:
            parts.append("CONTEXTO REAL DAS BASES E DOCUMENTOS IMPORTADOS:\n" + "\n\n".join(ctx_lines))
    else:
        parts.append("CONTEXTO REAL: Nenhum trecho correspondente foi encontrado nas bases ou documentos importados.")

    cleaned_qs = [q.strip()[:2000] for q in payload.questions if q.strip()]
    if len(cleaned_qs) == 1:
        parts.append(f"PERGUNTA DO USUÁRIO (modo={payload.task_type}):\n1. {cleaned_qs[0]}")
    else:
        numbered = "\n".join(f"{i}. {q}" for i, q in enumerate(cleaned_qs, start=1))
        parts.append(
            f"PERGUNTAS AGRUPADAS DO USUÁRIO ({len(cleaned_qs)} perguntas, modo={payload.task_type}). "
            "Responda a cada uma de forma clara e numerada:\n" + numbered
        )
    return "\n\n---\n\n".join(parts)


def _call_openrouter(
    settings: Settings,
    model: str,
    user_message: str,
) -> tuple[int, dict | None, str]:
    headers = {
        "Authorization": f"Bearer {settings.openrouter_api_key}",
        "Content-Type": "application/json",
        "HTTP-Referer": settings.app_base_url or "https://simplesmente100.github.io/orcamento-obras",
        "X-Title": "OrçaObras Pro",
    }
    body = {
        "model": model,
        "temperature": 0.15,
        "max_tokens": 1400,
        "messages": [
            {"role": "system", "content": STRICT_SYSTEM_PROMPT},
            {"role": "user", "content": user_message},
        ],
    }
    with httpx.Client(timeout=settings.openrouter_timeout_seconds) as client:
        resp = client.post(settings.openrouter_api_url, headers=headers, json=body)
    if resp.status_code == 200:
        try:
            return 200, resp.json(), ""
        except Exception:
            return 502, None, "Resposta JSON inválida do OpenRouter."
    err_text = ""
    try:
        err_data = resp.json()
        err_text = str(err_data.get("error", {}).get("message") or err_data.get("detail") or "")
    except Exception:
        err_text = resp.text[:200]
    return resp.status_code, None, err_text


@router.get("/status")
def assistant_status(
    ctx: AuthContext = Depends(get_current_context),
    settings: Settings = Depends(get_settings),
):
    _ = ctx
    return {
        "configured": bool(settings.openrouter_api_key),
        "model": settings.openrouter_model,
        "fallback_model": settings.openrouter_fallback_model,
        "rate_limit_per_min": settings.assistant_rate_limit_per_min,
    }


@router.post("/chat", response_model=AssistantChatResponse)
def assistant_chat(
    payload: AssistantChatRequest,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    settings: Settings = Depends(get_settings),
) -> AssistantChatResponse:
    cleaned_questions = [q.strip() for q in payload.questions if q.strip()]
    if not cleaned_questions:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Informe ao menos uma pergunta.")

    # Rate limit por usuário/organização (sem gravar conteúdo das conversas no banco)
    limiter = getattr(request.app.state, "assistant_rate_limiter", None)
    if limiter is not None:
        limiter.check(f"assistant:{ctx.organization.id}:{ctx.user.id}")

    # Pré-checagem leve de tema antes de chamar OpenRouter (economiza cota gratuita)
    if not is_on_topic(cleaned_questions, payload.task_type):
        return AssistantChatResponse(
            answer=OFF_TOPIC_REFUSAL,
            model="topic-guard",
            provider="topic_guard",
            off_topic_refused=True,
            question_count=len(cleaned_questions),
        )

    if not settings.openrouter_api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "ASSISTANT_NOT_CONFIGURED",
                "message": "Assistente não configurado: a chave OPENROUTER_API_KEY ainda não foi cadastrada no servidor.",
            },
        )

    user_message = _build_user_message(payload)
    models_to_try = [settings.openrouter_model]
    if settings.openrouter_fallback_model and settings.openrouter_fallback_model != settings.openrouter_model:
        models_to_try.append(settings.openrouter_fallback_model)

    last_status = 502
    last_err = ""
    for model_name in models_to_try:
        try:
            code, data, err = _call_openrouter(settings, model_name, user_message)
        except httpx.TimeoutException as exc:
            raise HTTPException(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                detail={"code": "ASSISTANT_TIMEOUT", "message": "Tempo esgotado ao aguardar resposta do OpenRouter. Tente novamente."},
            ) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail={"code": "ASSISTANT_UPSTREAM_ERROR", "message": "Falha de comunicação com o OpenRouter. Tente novamente."},
            ) from exc

        if code == 200 and data:
            choices = data.get("choices") or []
            content = ""
            if choices and isinstance(choices[0], dict):
                content = str((choices[0].get("message") or {}).get("content") or "").strip()
            if content:
                return AssistantChatResponse(
                    answer=content,
                    model=str(data.get("model") or model_name),
                    provider="openrouter",
                    off_topic_refused=False,
                    question_count=len(cleaned_questions),
                )
        last_status = code
        last_err = err
        # Fallback apenas em erros recuperáveis de modelo/cota
        if code not in (404, 429, 500, 502, 503):
            break

    if last_status == 429:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail={
                "code": "OPENROUTER_RATE_LIMIT",
                "message": "Limite temporário do modelo gratuito no OpenRouter atingido. Aguarde alguns segundos e tente novamente.",
            },
        )

    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail={
            "code": "OPENROUTER_ERROR",
            "message": f"Erro ao consultar o OpenRouter (HTTP {last_status}). {last_err[:120]}".strip(),
        },
    )