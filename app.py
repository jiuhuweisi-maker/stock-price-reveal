"""Local-only Stock Price Reveal server. Run: python app.py"""
from __future__ import annotations

import json
import shutil
import subprocess
import threading
import time
import uuid
import webbrowser
from pathlib import Path
from urllib.request import urlopen

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from stocks import router as stocks_router

ROOT = Path(__file__).resolve().parent
EXPORTS = ROOT / "exports"
EXPORTS.mkdir(exist_ok=True)

app = FastAPI(title="股票走势视频工作台", version="1.0")
app.include_router(stocks_router)


class ExportRequest(BaseModel):
    format: str = "mp4"
    fps: int = 24
    frames: int
    kind: str = "stock"


@app.middleware("http")
async def disable_static_cache(request: Request, call_next):
    response = await call_next(request)
    if request.url.path in {"/", "/stocks"} or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response


@app.get("/api/health")
def health():
    return {"ok": True, "ffmpeg": bool(shutil.which("ffmpeg")), "time": time.time()}


def frame_job(job_id: str) -> Path:
    try:
        safe_id = str(uuid.UUID(job_id))
    except ValueError as exc:
        raise HTTPException(404, "导出任务不存在") from exc
    folder = EXPORTS / ".frames" / safe_id
    if not folder.is_dir():
        raise HTTPException(404, "导出任务不存在")
    return folder


def cleanup_expired_frame_jobs(max_age: int = 2 * 60 * 60) -> None:
    """Remove abandoned frame uploads so interrupted exports cannot fill disk."""
    root = EXPORTS / ".frames"
    if not root.is_dir():
        return
    cutoff = time.time() - max_age
    for folder in root.iterdir():
        if not folder.is_dir():
            continue
        try:
            if folder.stat().st_mtime < cutoff:
                shutil.rmtree(folder)
        except OSError:
            continue


@app.post("/api/export/start")
def export_start(req: ExportRequest):
    if req.format not in ("mp4", "gif", "webm") or req.fps not in (24, 30) or not 1 <= req.frames <= 1800:
        raise HTTPException(400, "导出参数无效")
    if not shutil.which("ffmpeg"):
        raise HTTPException(503, "未找到 ffmpeg，请先安装 ffmpeg 并加入系统 PATH")
    cleanup_expired_frame_jobs()
    job_id = str(uuid.uuid4())
    folder = EXPORTS / ".frames" / job_id
    folder.mkdir(parents=True)
    (folder / "job.json").write_text(json.dumps(req.model_dump()), encoding="utf-8")
    return {"id": job_id}


@app.post("/api/export/{job_id}/batch")
async def export_batch(job_id: str, request: Request, start: int):
    folder = frame_job(job_id)
    config = json.loads((folder / "job.json").read_text(encoding="utf-8"))
    body = await request.body()
    if len(body) > 30_000_000 or start < 0 or start >= config["frames"]:
        raise HTTPException(413, "帧批次过大或编号无效")
    position = 0
    index = start
    while position < len(body):
        if position + 4 > len(body):
            raise HTTPException(400, "帧数据不完整")
        length = int.from_bytes(body[position:position + 4], "little")
        position += 4
        if length < 100 or length > 2_000_000 or position + length > len(body) or index >= config["frames"]:
            raise HTTPException(400, "JPEG 帧无效")
        frame = body[position:position + length]
        if not frame.startswith(b"\xff\xd8") or not frame.endswith(b"\xff\xd9"):
            raise HTTPException(400, "帧不是 JPEG")
        (folder / f"frame-{index:05}.jpg").write_bytes(frame)
        position += length
        index += 1
    return {"accepted": index - start}


@app.post("/api/export/{job_id}/finish")
def export_finish(job_id: str):
    folder = frame_job(job_id)
    config = json.loads((folder / "job.json").read_text(encoding="utf-8"))
    count = len(list(folder.glob("frame-*.jpg")))
    if count != config["frames"]:
        raise HTTPException(400, f"只收到 {count}/{config['frames']} 帧")
    output = EXPORTS / f"stock-reveal-{int(time.time())}-{uuid.uuid4().hex[:6]}.{config['format']}"
    source = str(folder / "frame-%05d.jpg")
    base = ["ffmpeg", "-y", "-framerate", str(config["fps"]), "-i", source]
    if config["format"] == "mp4":
        cmd = base + ["-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(output)]
    elif config["format"] == "gif":
        cmd = base + ["-vf", "fps=12,scale=540:-1:flags=lanczos", "-loop", "0", str(output)]
    else:
        cmd = base + ["-an", "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "5", "-b:v", "2M", str(output)]
    try:
        done = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
        if done.returncode:
            raise HTTPException(500, "ffmpeg 合成失败：" + done.stderr[-350:])
    except Exception:
        shutil.rmtree(folder, ignore_errors=True)
        output.unlink(missing_ok=True)
        raise
    shutil.rmtree(folder, ignore_errors=True)
    return {"url": f"/exports/{output.name}", "bytes": output.stat().st_size, "frames": count}


@app.get("/")
@app.get("/stocks")
def stock_workspace():
    return FileResponse(ROOT / "static" / "stocks.html")


app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")
app.mount("/exports", StaticFiles(directory=EXPORTS), name="exports")


if __name__ == "__main__":
    import uvicorn

    base_url = "http://127.0.0.1:8765"
    page = f"{base_url}/?v={int(time.time())}"
    try:
        with urlopen(base_url, timeout=1) as response:
            running = b"<title>" in response.read(1024)
    except OSError:
        running = False
    if running:
        webbrowser.open(page)
    else:
        threading.Timer(1.0, lambda: webbrowser.open(page)).start()
        uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")
