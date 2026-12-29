FROM python:3.12-slim

LABEL org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/Si-Jiu/class-song-request"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    XDG_CACHE_HOME=/tmp/.cache \
    DENO_DIR=/tmp/deno-cache

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp needs a supported JS runtime (Deno >= 2.3.0 or Node >= 22) to solve
# YouTube signature/n challenges. Debian's nodejs is too old, so ship Deno.
# Pin the version tag (no --platform=$BUILDPLATFORM) so the binary always
# matches the target architecture and builds stay reproducible.
COPY --from=denoland/deno:bin-2.9.10 /deno /usr/local/bin/deno

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY pyproject.toml ./
COPY app ./app
COPY tests ./tests

RUN mkdir -p /data /downloads /cookies

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
