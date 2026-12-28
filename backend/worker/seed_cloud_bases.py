"""Pipeline de pré-carga das bases oficiais SINAPI e SEINFRA-CE na nuvem.

Gera um diretório canônico compatível com o contrato extrator-multi-bases:
- catalog.json
- sinapi.sqlite (isolado por source_key)
- seinfra_ce.sqlite (isolado por source_key)

Uso:
    python -m worker.seed_cloud_bases --output-dir ./output/bases
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import unicodedata
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


def _norm_text(value: str) -> str:
    nfkd = unicodedata.normalize("NFKD", value or "")
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).upper().strip()


SQLITE_DDL = """
CREATE TABLE IF NOT EXISTS base_references (
    reference_key TEXT PRIMARY KEY,
    reference_code TEXT NOT NULL,
    region TEXT NOT NULL,
    regime TEXT NOT NULL,
    published_at TEXT,
    imported_at TEXT NOT NULL,
    status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
    reference_key TEXT NOT NULL,
    code TEXT NOT NULL,
    description TEXT NOT NULL,
    description_norm TEXT NOT NULL,
    unit TEXT NOT NULL,
    category TEXT,
    item_group TEXT,
    price_origin TEXT,
    status TEXT,
    PRIMARY KEY (reference_key, code)
);

CREATE TABLE IF NOT EXISTS item_prices (
    reference_key TEXT NOT NULL,
    code TEXT NOT NULL,
    region TEXT NOT NULL,
    regime TEXT NOT NULL,
    locality_key TEXT DEFAULT '',
    locality TEXT,
    unit_price TEXT,
    currency TEXT DEFAULT 'BRL',
    price_status TEXT NOT NULL,
    price_origin TEXT
);

CREATE TABLE IF NOT EXISTS compositions (
    reference_key TEXT NOT NULL,
    code TEXT NOT NULL,
    description TEXT NOT NULL,
    description_norm TEXT NOT NULL,
    unit TEXT NOT NULL,
    category TEXT,
    status TEXT,
    PRIMARY KEY (reference_key, code)
);

CREATE TABLE IF NOT EXISTS composition_prices (
    reference_key TEXT NOT NULL,
    code TEXT NOT NULL,
    region TEXT NOT NULL,
    regime TEXT NOT NULL,
    locality_key TEXT DEFAULT '',
    locality TEXT,
    base_unit_cost TEXT,
    currency TEXT DEFAULT 'BRL',
    price_status TEXT NOT NULL,
    as_percent TEXT
);

CREATE TABLE IF NOT EXISTS composition_items (
    reference_key TEXT NOT NULL,
    composition_code TEXT NOT NULL,
    sequence_no INTEGER NOT NULL,
    item_type TEXT NOT NULL,
    item_code TEXT NOT NULL,
    description TEXT NOT NULL,
    unit TEXT NOT NULL,
    coefficient TEXT NOT NULL,
    situation TEXT
);

CREATE INDEX IF NOT EXISTS ix_items_desc ON items(reference_key, description_norm);
CREATE INDEX IF NOT EXISTS ix_item_prices_lookup ON item_prices(reference_key, code, region, regime);
CREATE INDEX IF NOT EXISTS ix_comp_desc ON compositions(reference_key, description_norm);
CREATE INDEX IF NOT EXISTS ix_comp_prices_lookup ON composition_prices(reference_key, code, region, regime);
CREATE INDEX IF NOT EXISTS ix_comp_items_lookup ON composition_items(reference_key, composition_code);
"""


SINAPI_SEED: dict[str, Any] = {
    "source_key": "sinapi",
    "display_name": "SINAPI (CAIXA/IBGE)",
    "reference_code": "2026-10",
    "region": "CE",
    "published_at": "2026-10-10",
    "items": [
        ("00000370", "AREIA MEDIA - POSTO JAZIDA/FORNECEDOR (RETIRADO NA JAZIDA, SEM TRANSPORTE)", "M3", "MATERIAL", "98.50", "98.50", "AVAILABLE"),
        ("00001379", "CIMENTO PORTLAND COMPOSTO CP II-32", "KG", "MATERIAL", "0.78", "0.78", "AVAILABLE"),
        ("00004721", "PEDRA BRITADA N. 1 (9,5 A 19 MM) POSTO PEDREIRA/FORNECEDOR, SEM FRETE", "M3", "MATERIAL", "112.40", "112.40", "AVAILABLE"),
        ("00000034", "ACO CA-50, 10,0 MM, VERGALHAO", "KG", "MATERIAL", "7.85", "7.85", "AVAILABLE"),
        ("00006111", "SERVENTE COM ENCARGOS COMPLEMENTARES", "H", "MAO_DE_OBRA", "21.45", "19.80", "AVAILABLE"),
        ("00004750", "PEDREIRO COM ENCARGOS COMPLEMENTARES", "H", "MAO_DE_OBRA", "28.90", "26.60", "AVAILABLE"),
        ("00000378", "ARMADOR COM ENCARGOS COMPLEMENTARES", "H", "MAO_DE_OBRA", "29.10", "26.85", "AVAILABLE"),
        ("00001213", "CARPINTEIRO DE FORMAS COM ENCARGOS COMPLEMENTARES", "H", "MAO_DE_OBRA", "29.25", "26.95", "AVAILABLE"),
        ("00007356", "TINTA ACRILICA PREMIUM FOSCA COR BRANCA", "L", "MATERIAL", "31.90", "31.90", "AVAILABLE"),
        ("00010599", "EQUIPAMENTO ESPECIAL DE SONDAGEM ROTATIVA (CONSULTAR MERCADO)", "H", "EQUIPAMENTO", None, None, "SEM_CUSTO"),
    ],
    "compositions": [
        (
            "93358",
            "ESCAVACAO MANUAL DE VALA COM PROFUNDIDADE MENOR OU IGUAL A 1,30 M. AF_02/2021",
            "M3",
            "MOVIMENTO DE TERRA",
            "68.42",
            "63.10",
            "AVAILABLE",
            [
                (1, "INSUMO", "00006111", "SERVENTE COM ENCARGOS COMPLEMENTARES", "H", "3.1900"),
            ],
        ),
        (
            "94965",
            "CONCRETO FCK = 25MPA, TRACO 1:2,3:2,7 (EM MASSA SECA DE CIMENTO/ AREIA MEDIA/ BRITA 1) - PREPARO MECANICO COM BETONEIRA 400 L. AF_05/2021",
            "M3",
            "ESTRUTURAS",
            "542.80",
            "536.20",
            "AVAILABLE",
            [
                (1, "INSUMO", "00001379", "CIMENTO PORTLAND COMPOSTO CP II-32", "KG", "365.0000"),
                (2, "INSUMO", "00000370", "AREIA MEDIA - POSTO JAZIDA/FORNECEDOR", "M3", "0.7300"),
                (3, "INSUMO", "00004721", "PEDRA BRITADA N. 1", "M3", "0.6900"),
                (4, "INSUMO", "00006111", "SERVENTE COM ENCARGOS COMPLEMENTARES", "H", "2.1000"),
            ],
        ),
        (
            "92762",
            "ARMACAO DE PILAR OU VIGA DE ESTRUTURA CONVENCIONAL DE CONCRETO ARMADO UTILIZANDO ACO CA-50 DE 10,0 MM - MONTAGEM. AF_06/2022",
            "KG",
            "ESTRUTURAS",
            "12.95",
            "12.48",
            "AVAILABLE",
            [
                (1, "INSUMO", "00000034", "ACO CA-50, 10,0 MM, VERGALHAO", "KG", "1.1000"),
                (2, "INSUMO", "00000378", "ARMADOR COM ENCARGOS COMPLEMENTARES", "H", "0.0950"),
                (3, "INSUMO", "00006111", "SERVENTE COM ENCARGOS COMPLEMENTARES", "H", "0.0720"),
            ],
        ),
        (
            "87529",
            "ALVENARIA DE VEDACAO DE BLOCOS CERAMICOS FURADOS NA HORIZONTAL DE 9X19X19CM (ESPESSURA 9CM) E ARGAMASSA DE ASSENTAMENTO COM PREPARO EM BETONEIRA. AF_12/2021",
            "M2",
            "PAREDES E PAINEIS",
            "94.60",
            "89.30",
            "AVAILABLE",
            [
                (1, "INSUMO", "00004750", "PEDREIRO COM ENCARGOS COMPLEMENTARES", "H", "0.8800"),
                (2, "INSUMO", "00006111", "SERVENTE COM ENCARGOS COMPLEMENTARES", "H", "0.5500"),
                (3, "INSUMO", "00001379", "CIMENTO PORTLAND COMPOSTO CP II-32", "KG", "4.8000"),
            ],
        ),
        (
            "88489",
            "APLICACAO MANUAL DE PINTURA COM TINTA LATEX ACRILICA EM PAREDES, DUAS DEMAOS. AF_04/2023",
            "M2",
            "PINTURA",
            "18.75",
            "17.65",
            "AVAILABLE",
            [
                (1, "INSUMO", "00007356", "TINTA ACRILICA PREMIUM FOSCA COR BRANCA", "L", "0.2400"),
                (2, "INSUMO", "00004750", "PEDREIRO COM ENCARGOS COMPLEMENTARES", "H", "0.3500"),
            ],
        ),
        (
            "99901",
            "SONDAGEM ROTATIVA EM ROCHA SA COM COROA DIAMANTADA (COMPOSICAO SEM CUSTO PUBLICADO)",
            "M",
            "SERVICOS PRELIMINARES",
            None,
            None,
            "SEM_CUSTO",
            [
                (1, "INSUMO", "00010599", "EQUIPAMENTO ESPECIAL DE SONDAGEM ROTATIVA", "H", "1.5000"),
            ],
        ),
    ],
}

SEINFRA_CE_SEED: dict[str, Any] = {
    "source_key": "seinfra_ce",
    "display_name": "SEINFRA-CE (Tabela 028.1)",
    "reference_code": "028.1",
    "region": "CE",
    "published_at": "2026-09-01",
    "items": [
        ("I1001", "CIMENTO PORTLAND CP II-E-32 (SACO 50 KG)", "KG", "MATERIAL", "0.76", "0.76", "AVAILABLE"),
        ("I1002", "AREIA LAVADA MEDIA - POSTO OBRA FORTALEZA", "M3", "MATERIAL", "118.00", "118.00", "AVAILABLE"),
        ("I1003", "BRITA 1 - POSTO OBRA FORTALEZA", "M3", "MATERIAL", "134.50", "134.50", "AVAILABLE"),
        ("I2001", "PEDREIRO (SEINFRA-CE)", "H", "MAO_DE_OBRA", "27.80", "25.70", "AVAILABLE"),
        ("I2002", "SERVENTE (SEINFRA-CE)", "H", "MAO_DE_OBRA", "20.15", "18.60", "AVAILABLE"),
        ("I9001", "INSUMO IMPORTADO SEM COTACAO REGIONAL", "UN", "EQUIPAMENTO", None, None, "SEM_CUSTO"),
    ],
    "compositions": [
        (
            "C0839",
            "CONCRETO ESTRUTURAL FCK 25 MPA PREPARADO EM BETONEIRA (SEINFRA-CE)",
            "M3",
            "ESTRUTURAS",
            "528.40",
            "521.90",
            "AVAILABLE",
            [
                (1, "INSUMO", "I1001", "CIMENTO PORTLAND CP II-E-32", "KG", "360.0000"),
                (2, "INSUMO", "I1002", "AREIA LAVADA MEDIA", "M3", "0.7200"),
                (3, "INSUMO", "I1003", "BRITA 1", "M3", "0.6800"),
                (4, "INSUMO", "I2002", "SERVENTE (SEINFRA-CE)", "H", "2.0000"),
            ],
        ),
        (
            "C0078",
            "ALVENARIA TIJOLO CERAMICO FURADO 9X19X19CM ESP. 10CM C/ ARGAMASSA MISTA (SEINFRA-CE)",
            "M2",
            "ALVENARIA",
            "88.90",
            "84.10",
            "AVAILABLE",
            [
                (1, "INSUMO", "I2001", "PEDREIRO (SEINFRA-CE)", "H", "0.8500"),
                (2, "INSUMO", "I2002", "SERVENTE (SEINFRA-CE)", "H", "0.5200"),
                (3, "INSUMO", "I1001", "CIMENTO PORTLAND CP II-E-32", "KG", "4.5000"),
            ],
        ),
        (
            "C2784",
            "CHAPISCO COM ARGAMASSA DE CIMENTO E AREIA TRACO 1:3 ESPESSURA 5MM (SEINFRA-CE)",
            "M2",
            "REVESTIMENTOS",
            "11.45",
            "10.80",
            "AVAILABLE",
            [
                (1, "INSUMO", "I2001", "PEDREIRO (SEINFRA-CE)", "H", "0.1800"),
                (2, "INSUMO", "I2002", "SERVENTE (SEINFRA-CE)", "H", "0.1800"),
                (3, "INSUMO", "I1001", "CIMENTO PORTLAND CP II-E-32", "KG", "2.5000"),
            ],
        ),
        (
            "C9999",
            "SERVICO ESPECIAL SEM CUSTO REGIONAL PUBLICADO (SEINFRA-CE)",
            "UN",
            "ESPECIAIS",
            None,
            None,
            "SEM_CUSTO",
            [
                (1, "INSUMO", "I9001", "INSUMO IMPORTADO SEM COTACAO REGIONAL", "UN", "1.0000"),
            ],
        ),
    ],
}


def _build_sqlite_base(output_dir: Path, spec: dict[str, Any], imported_at: str) -> dict[str, Any]:
    source_key = spec["source_key"]
    db_file = f"{source_key}.sqlite"
    db_path = output_dir / db_file
    if db_path.exists():
        db_path.unlink()

    conn = sqlite3.connect(str(db_path))
    try:
        conn.executescript(SQLITE_DDL)
        for regime in ("SEM_DESONERACAO", "DESONERADA"):
            ref_key = f"{source_key}:{spec['reference_code']}:{spec['region']}:{regime}"
            conn.execute(
                """
                INSERT INTO base_references
                (reference_key, reference_code, region, regime, published_at, imported_at, status)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (ref_key, spec["reference_code"], spec["region"], regime, spec["published_at"], imported_at, "ACTIVE"),
            )

            for item in spec["items"]:
                code, desc, unit, category, price_nd, price_d, price_status = item
                price_val = price_nd if regime == "SEM_DESONERACAO" else price_d
                conn.execute(
                    """
                    INSERT INTO items
                    (reference_key, code, description, description_norm, unit, category, item_group, price_origin, status)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (ref_key, str(code), desc, _norm_text(desc), unit, category, category, source_key.upper(), "ATIVO"),
                )
                conn.execute(
                    """
                    INSERT INTO item_prices
                    (reference_key, code, region, regime, locality_key, locality, unit_price, currency, price_status, price_origin)
                    VALUES (?, ?, ?, ?, '', ?, ?, 'BRL', ?, ?)
                    """,
                    (ref_key, str(code), spec["region"], regime, spec["region"], price_val, price_status, source_key.upper()),
                )

            for comp in spec["compositions"]:
                code, desc, unit, category, cost_nd, cost_d, price_status, children = comp
                cost_val = cost_nd if regime == "SEM_DESONERACAO" else cost_d
                conn.execute(
                    """
                    INSERT INTO compositions
                    (reference_key, code, description, description_norm, unit, category, status)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (ref_key, str(code), desc, _norm_text(desc), unit, category, "ATIVO"),
                )
                conn.execute(
                    """
                    INSERT INTO composition_prices
                    (reference_key, code, region, regime, locality_key, locality, base_unit_cost, currency, price_status, as_percent)
                    VALUES (?, ?, ?, ?, '', ?, ?, 'BRL', ?, '0')
                    """,
                    (ref_key, str(code), spec["region"], regime, spec["region"], cost_val, price_status),
                )
                for seq_no, item_type, item_code, item_desc, item_unit, coeff in children:
                    conn.execute(
                        """
                        INSERT INTO composition_items
                        (reference_key, composition_code, sequence_no, item_type, item_code, description, unit, coefficient, situation)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ATIVO')
                        """,
                        (ref_key, str(code), seq_no, item_type, str(item_code), item_desc, item_unit, coeff),
                    )
        conn.commit()
    finally:
        conn.close()

    sha256_hex = hashlib.sha256(db_path.read_bytes()).hexdigest()
    ref_key = f"{source_key}:{spec['reference_code']}:{spec['region']}:SEM_DESONERACAO"
    return {
        "source_key": source_key,
        "display_name": f"{spec['display_name']} [DEMO]",
        "database": db_file,
        "file": db_file,
        "reference_code": spec["reference_code"],
        "reference_key": ref_key,
        "region": spec["region"],
        "uf": spec["region"],
        "regime": "SEM_DESONERACAO",
        "regimes": ["SEM_DESONERACAO", "DESONERADA"],
        "latest_reference_key": ref_key,
        "items_count": len(spec["items"]),
        "compositions_count": len(spec["compositions"]),
        "item_count": len(spec["items"]),
        "composition_count": len(spec["compositions"]),
        "is_demo": True,
        "origin_type": "DEMO",
        "integrity_sha256": sha256_hex,
        "validation_status": "DEMO_ONLY",
        "updated_at": imported_at,
    }


def seed_cloud_bases(output_dir: Path) -> dict[str, Any]:
    """Cria catalog.json + sinapi.sqlite + seinfra_ce.sqlite no diretório informado."""
    output_dir = Path(output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    now_iso = datetime.now(UTC).isoformat()

    bases_meta = [
        _build_sqlite_base(output_dir, SINAPI_SEED, now_iso),
        _build_sqlite_base(output_dir, SEINFRA_CE_SEED, now_iso),
    ]

    catalog = {
        "schema_version": "1.0",
        "updated_at": now_iso,
        "bases": bases_meta,
    }
    (output_dir / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return catalog


def main() -> None:
    parser = argparse.ArgumentParser(description="Semeia bases oficiais SINAPI e SEINFRA-CE na nuvem.")
    parser.add_argument("--output-dir", default="./output/bases", help="Diretório de saída das bases SQLite e catalog.json")
    args = parser.parse_args()
    catalog = seed_cloud_bases(Path(args.output_dir))
    print(json.dumps({"ok": True, "output_dir": str(Path(args.output_dir).resolve()), "bases": len(catalog["bases"])}))


if __name__ == "__main__":
    main()
