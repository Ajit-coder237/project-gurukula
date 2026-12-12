from __future__ import annotations

import hmac
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from queue import Queue
from threading import Lock, Thread
from typing import Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, model_validator

app = FastAPI(title="TutorOS Animation Service")
MEDIA_DIR = Path(os.getenv("MEDIA_DIR", "./media")).resolve()
JOBS_DIR = MEDIA_DIR / "jobs"
JOBS_DIR.mkdir(parents=True, exist_ok=True)
SCENE_FILE = Path(__file__).with_name("scene.py")
RENDER_TIMEOUT_S = int(os.getenv("RENDER_TIMEOUT_S", "300"))
JOB_ID_PATTERN = r"^[A-Za-z0-9_-]{8,64}$"

job_queue: Queue[str] = Queue()
state_lock = Lock()

ConceptType = Literal[
    "graphing_functions",
    "calculus_intuition",
    "geometric_transformations",
    "probability_statistics",
    "algorithm_data_structures",
]
FunctionName = Literal["linear", "square", "cube", "sin", "cos", "exp", "log"]


class SceneSpec(BaseModel):
    """Everything the fixed scene can draw. Text is data, never code."""

    title: str = Field(min_length=1, max_length=80)
    steps: list[str] = Field(default_factory=list, max_length=6)
    function: Optional[FunctionName] = None
    points: list[tuple[float, float]] = Field(default_factory=list, max_length=20)
    xRange: tuple[float, float] = (-4.0, 4.0)

    @model_validator(mode="after")
    def check_bounds(self) -> "SceneSpec":
        if any(not 1 <= len(step) <= 120 for step in self.steps):
            raise ValueError("each step must be 1-120 characters")
        x_min, x_max = self.xRange
        if not -50 <= x_min < x_max <= 50:
            raise ValueError("xRange must be increasing and within [-50, 50]")
        if any(not x_min <= x <= x_max for x, _ in self.points):
            raise ValueError("points must lie inside xRange")
        return self


class JobRequest(BaseModel):
    job_id: str = Field(pattern=JOB_ID_PATTERN)
    lesson_id: str = Field(min_length=1, max_length=64)
    concept_type: ConceptType
    spec: SceneSpec


def require_token(authorization: str = Header(default="")) -> None:
    # Only the web app may queue or read renders; fail closed when unconfigured.
    token = os.getenv("ANIMATION_SERVICE_TOKEN", "")
    if not token:
        raise HTTPException(status_code=503, detail="Service token not configured")
    if not hmac.compare_digest(authorization, f"Bearer {token}"):
        raise HTTPException(status_code=401, detail="Unauthorized")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def load_job(job_id: str) -> Optional[dict]:
    if not re.fullmatch(JOB_ID_PATTERN, job_id):
        return None
    path = JOBS_DIR / f"{job_id}.json"
    return json.loads(path.read_text()) if path.exists() else None


def save_job(job: dict) -> None:
    # Job state lives on disk so a restart does not lose queued or finished work.
    path = JOBS_DIR / f"{job['job_id']}.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(job))
    tmp.replace(path)


def update_job(job_id: str, **changes: object) -> None:
    with state_lock:
        job = load_job(job_id)
        if job:
            save_job({**job, **changes, "updated_at": _now()})


def render(job: dict) -> Path:
    job_dir = MEDIA_DIR / job["job_id"]
    job_dir.mkdir(parents=True, exist_ok=True)
    spec_path = job_dir / "spec.json"
    spec_path.write_text(json.dumps(job["spec"]))
    subprocess.run(
        [
            sys.executable, "-m", "manim", "render", str(SCENE_FILE), "TutorScene",
            "-qm", "--media_dir", str(job_dir), "-o", job["job_id"],
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=RENDER_TIMEOUT_S,
        env={**os.environ, "SCENE_SPEC": str(spec_path)},
    )
    output = next(job_dir.rglob(f"{job['job_id']}.mp4"), None)
    if output is None:
        raise RuntimeError("Manim finished without producing a video")
    return output


def worker() -> None:
    while True:
        job_id = job_queue.get()
        try:
            job = load_job(job_id)
            if not job or job["status"] in ("COMPLETED", "FAILED"):
                continue
            update_job(job_id, status="RENDERING")
            output = render(job)
            update_job(job_id, status="COMPLETED", output_path=str(output))
        except subprocess.CalledProcessError as exc:
            update_job(job_id, status="FAILED", error=(exc.stderr or str(exc))[-500:])
        except Exception as exc:  # noqa: BLE001
            update_job(job_id, status="FAILED", error=str(exc)[-500:])
        finally:
            job_queue.task_done()


def requeue_unfinished() -> None:
    for path in sorted(JOBS_DIR.glob("*.json")):
        job = json.loads(path.read_text())
        if job["status"] in ("QUEUED", "RENDERING"):
            job_queue.put(job["job_id"])


requeue_unfinished()
Thread(target=worker, daemon=True).start()


def public(job: dict) -> dict:
    return {key: job.get(key) for key in ("job_id", "status", "error", "created_at", "updated_at")}


@app.get("/health")
def health() -> dict:
    return {"ok": True, "time": _now(), "queued": job_queue.qsize()}


@app.post("/jobs", status_code=202, dependencies=[Depends(require_token)])
def create_job(payload: JobRequest) -> dict:
    with state_lock:
        existing = load_job(payload.job_id)
        if existing:  # idempotent retry from the web app
            return public(existing)
        job = {
            "job_id": payload.job_id,
            "lesson_id": payload.lesson_id,
            "concept_type": payload.concept_type,
            "spec": payload.spec.model_dump(),
            "status": "QUEUED",
            "created_at": _now(),
            "updated_at": _now(),
        }
        save_job(job)
    job_queue.put(payload.job_id)
    return public(job)


@app.get("/jobs/{job_id}", dependencies=[Depends(require_token)])
def get_job(job_id: str) -> dict:
    job = load_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return public(job)


@app.get("/jobs/{job_id}/video", dependencies=[Depends(require_token)])
def get_video(job_id: str) -> FileResponse:
    job = load_job(job_id)
    if not job or job["status"] != "COMPLETED" or not job.get("output_path"):
        raise HTTPException(status_code=404, detail="Video not ready")
    return FileResponse(job["output_path"], media_type="video/mp4")
