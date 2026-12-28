"""Ambiente Alembic com suporte a PostgreSQL e SQLite (batch mode)."""
from __future__ import annotations

import os
from logging.config import fileConfig

from alembic import context
from sqlalchemy import engine_from_config, pool

from app.database import Base, normalize_database_url, resolve_database_url
from app import models  # noqa: F401  # garante registro dos modelos na metadata

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def get_database_url() -> str:
    raw = resolve_database_url(default="") or config.get_main_option("sqlalchemy.url") or ""
    return normalize_database_url(raw)


def ensure_postgres_alembic_version_capacity(connection) -> None:
    """Alembic cria version_num como VARCHAR(32); a revisão 0005 tem 35 caracteres.

    O SQLite não aplica o limite, mas o PostgreSQL aborta o upgrade com
    StringDataRightTruncation. Cria/amplia a coluna antes de migrar.
    """
    if connection.dialect.name != "postgresql":
        return
    connection.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS alembic_version (
            version_num VARCHAR(255) NOT NULL,
            CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
        )
        """
    )
    connection.exec_driver_sql(
        "ALTER TABLE alembic_version ALTER COLUMN version_num TYPE VARCHAR(255)"
    )
    connection.commit()


def run_migrations_offline() -> None:
    url = get_database_url()
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        render_as_batch=url.startswith("sqlite"),
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    url = get_database_url()
    cfg_section = config.get_section(config.config_ini_section, {})
    cfg_section["sqlalchemy.url"] = url

    connectable = engine_from_config(
        cfg_section,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    with connectable.connect() as connection:
        ensure_postgres_alembic_version_capacity(connection)
        is_sqlite = connection.dialect.name == "sqlite"
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            render_as_batch=is_sqlite,
        )

        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
