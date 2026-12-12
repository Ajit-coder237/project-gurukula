"""Runs without Manim: render() is replaced by a fake."""
import os
import tempfile
import time
from pathlib import Path

os.environ["MEDIA_DIR"] = tempfile.mkdtemp()
os.environ["ANIMATION_SERVICE_TOKEN"] = "test-token"

from fastapi.testclient import TestClient  # noqa: E402

from app import main  # noqa: E402

AUTH = {"Authorization": "Bearer test-token"}
SPEC = {"title": 'Slope "); import os #', "steps": ["Rise over run"], "function": "linear"}


def fake_render(job: dict) -> Path:
    out = Path(os.environ["MEDIA_DIR"]) / f"{job['job_id']}.mp4"
    out.write_bytes(b"fake")
    return out


main.render = fake_render
client = TestClient(main.app)


def job(job_id: str, **spec: object) -> dict:
    return {
        "job_id": job_id,
        "lesson_id": "lesson-1",
        "concept_type": "graphing_functions",
        "spec": {**SPEC, **spec},
    }


def wait_for(job_id: str) -> dict:
    for _ in range(50):
        body = client.get(f"/jobs/{job_id}", headers=AUTH).json()
        if body["status"] in ("COMPLETED", "FAILED"):
            return body
        time.sleep(0.05)
    raise AssertionError("job did not finish")


def test_rejects_missing_or_wrong_token() -> None:
    assert client.post("/jobs", json=job("job-aaaaaaaa")).status_code == 401
    assert client.get("/jobs/job-aaaaaaaa", headers={"Authorization": "Bearer x"}).status_code == 401


def test_renders_and_serves_video_idempotently() -> None:
    first = client.post("/jobs", json=job("job-bbbbbbbb"), headers=AUTH)
    assert first.status_code == 202
    assert client.post("/jobs", json=job("job-bbbbbbbb"), headers=AUTH).status_code == 202
    assert wait_for("job-bbbbbbbb")["status"] == "COMPLETED"
    assert client.get("/jobs/job-bbbbbbbb/video", headers=AUTH).content == b"fake"


def test_spec_is_stored_as_data_not_code() -> None:
    client.post("/jobs", json=job("job-cccccccc"), headers=AUTH)
    wait_for("job-cccccccc")
    assert main.load_job("job-cccccccc")["spec"]["title"] == SPEC["title"]
    assert SPEC["title"] not in main.SCENE_FILE.read_text()


def test_rejects_invalid_specs_and_ids() -> None:
    bad = [
        job("job-dddddddd", function="__import__"),
        job("job-dddddddd", steps=["x"] * 7),
        job("job-dddddddd", points=[[99, 0]]),
        job("../../etc/passwd"),
    ]
    for body in bad:
        assert client.post("/jobs", json=body, headers=AUTH).status_code == 422
    assert client.get("/jobs/..", headers=AUTH).status_code == 404
