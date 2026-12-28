FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py security.py validation.py events_store.py tags_store.py map_store.py hole_assigner.py scorecard_store.py round_analysis.py coach.py local_time.py owner_scope.py osm_courses.py import_courses.py set_web_auth.py club_catalog.json course_schema.json ./
COPY migrations ./migrations
USER 10001
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
