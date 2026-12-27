# Backend FastAPI — OrçaObras Pro

Servidor REST opcional para consultar bases SQLite grandes geradas pelo `extrator_multi_bases_v1_1` sem precisar carregá-las na memória do navegador.

## Como executar

```bash
cd backend
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# Aponte para a pasta onde o extrator gerou catalog.json e os arquivos .sqlite
export ORCAOBRAS_BASES_DIR=/caminho/para/output/bases
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

## Endpoints

- `GET /api/bases`
- `GET /api/bases/{source_key}/references`
- `GET /api/bases/{source_key}/items?reference_key=...&region=CE&regime=SEM_DESONERACAO&q=cimento`
- `GET /api/bases/{source_key}/compositions?reference_key=...&region=CE&regime=DESONERADA&q=alvenaria`
- `GET /api/bases/{source_key}/compositions/{code}/items?reference_key=...`

Todos os `source_key` são validados estritamente contra `catalog.json` e todas as consultas usam *bind parameters*.
