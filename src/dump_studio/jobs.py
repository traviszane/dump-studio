"""Tiny background job runner (one worker: exports are CPU/ffmpeg heavy)."""

from __future__ import annotations

import threading
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field

_pool = ThreadPoolExecutor(max_workers=1)
_lock = threading.Lock()
JOBS: dict[str, "Job"] = {}


@dataclass
class Job:
    id: str
    kind: str
    total: int = 0
    done: int = 0
    current: str = ""
    current_progress: float = 0.0
    status: str = "queued"  # queued | running | done | error
    out_dir: str = ""
    outputs: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)

    @property
    def progress(self) -> float:
        if self.total == 0:
            return 1.0 if self.status == "done" else 0.0
        return min(1.0, (self.done + self.current_progress) / self.total)

    def to_dict(self) -> dict:
        return {**asdict(self), "progress": round(self.progress, 4)}


def submit(kind: str, fn, total: int = 0) -> Job:
    """fn(job) does the work and updates job.done/current/outputs."""
    job = Job(uuid.uuid4().hex[:10], kind, total)
    with _lock:
        JOBS[job.id] = job

    def run():
        job.status = "running"
        try:
            fn(job)
            job.status = "done"
        except Exception as e:  # surfaced to the UI
            job.errors.append(f"{e}")
            traceback.print_exc()
            job.status = "error"

    _pool.submit(run)
    return job


def get(job_id: str) -> Job | None:
    return JOBS.get(job_id)
