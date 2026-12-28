FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN groupadd --gid 10001 appuser && \
    useradd --uid 10001 --gid appuser --shell /usr/sbin/nologin --create-home appuser

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .
RUN chmod +x /app/entrypoint.sh && \
    mkdir -p /data/bases /data/media /var/data/orcaobras/bases /var/data/orcaobras/media && \
    chown -R appuser:appuser /app /data /var/data/orcaobras

USER appuser

EXPOSE 8000

ENTRYPOINT ["/app/entrypoint.sh"]
