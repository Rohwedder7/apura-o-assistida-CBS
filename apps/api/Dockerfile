FROM ghcr.io/astral-sh/uv:0.13.9 AS uv
FROM python:3.12-slim-bookworm
COPY --from=uv /uv /bin/uv
ENV UV_PROJECT_ENVIRONMENT=/app/.venv PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY apps/api/pyproject.toml apps/api/uv.lock ./
RUN uv sync --locked --no-dev
COPY apps/api/cbs ./cbs
COPY fixtures ./fixtures
COPY contracts/schemas/rfb ./contracts/schemas/rfb
# SPEC 06D: pontos de montagem dos volumes do cofre (AppRole por serviço) com dono 10001 desde a criação.
RUN mkdir -p /var/lib/cbs/raw /var/lib/cbs/sap && chmod 0700 /var/lib/cbs/raw /var/lib/cbs/sap \
    && chown -R 10001:10001 /var/lib/cbs \
    && mkdir -p /run/cbs-cofre/api /run/cbs-cofre/worker /run/cbs-cofre/approle /run/cbs-cofre/recuperacao \
    && chmod 0700 /run/cbs-cofre/api /run/cbs-cofre/worker /run/cbs-cofre/approle /run/cbs-cofre/recuperacao \
    && chown -R 10001:10001 /run/cbs-cofre
USER 10001:10001
CMD ["/app/.venv/bin/uvicorn", "cbs.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
