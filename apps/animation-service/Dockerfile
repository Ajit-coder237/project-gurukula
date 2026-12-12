FROM python:3.11-slim
ENV MEDIA_DIR=/data/media
RUN apt-get update && apt-get install -y build-essential ffmpeg libcairo2-dev libpango1.0-dev pkg-config fonts-noto-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pyproject.toml ./
RUN pip install --no-cache-dir fastapi uvicorn pydantic manim numpy
COPY app ./app
VOLUME /data
EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
