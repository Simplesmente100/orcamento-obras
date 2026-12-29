"""Testes de regressão para busca multi-palavra, relevância e preço zero (U-007, U-008, U-018)."""
from __future__ import annotations

from app.routers.bases import _build_search_clauses, tokenize_search_query


def test_u007_tokenize_multi_word_removes_stopwords_and_accents():
    assert tokenize_search_query("locação de obra") == ["LOCACAO", "OBRA"]
    assert tokenize_search_query("alvenaria de vedação") == ["ALVENARIA", "VEDACAO"]
    assert tokenize_search_query("de") == ["DE"]


def test_u008_u018_search_clauses_require_all_tokens_and_rank_priced_prefix_first():
    tokens = tokenize_search_query("locação de obra")
    where_sql, order_sql, params = _build_search_clauses("c", "p", "base_unit_cost", tokens, "LOCACAO DE OBRA", is_pg=False)
    assert "AND" in where_sql
    assert params["tok_0"] == "%LOCACAO%"
    assert params["tok_1"] == "%OBRA%"
    assert params["prefix_pat"] == "LOCACAO%"
    assert "price_status = 'AVAILABLE'" in order_sql
    assert "description_norm LIKE :prefix_pat" in order_sql
