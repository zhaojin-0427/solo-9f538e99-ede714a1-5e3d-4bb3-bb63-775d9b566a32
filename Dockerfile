FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    COMMBOARD_DATA=/data

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY commboard ./commboard

RUN useradd -r -u 10001 app && mkdir -p /data && chown app /data
USER app

EXPOSE 8000
CMD ["gunicorn", "--bind", "0.0.0.0:8000", "--workers", "2", "commboard.app:create_app()"]
