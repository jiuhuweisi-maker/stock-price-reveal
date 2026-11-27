import asyncio
import os
import time
from fastapi import HTTPException, Request
from fastapi.responses import Response
import pytest

import app as server
from stocks import market_details, tencent_symbol


def test_market_details_and_tencent_symbols():
    assert tencent_symbol("1.600519") == "sh600519"
    assert tencent_symbol("0.000001") == "sz000001"
    assert tencent_symbol("0.830799") == "bj830799"
    assert tencent_symbol("116.00700") == "hk00700"
    assert tencent_symbol("105.NVDA") == "usNVDA.OQ"
    assert market_details("116.00700")["currency"] == "HKD"
    assert market_details("116.80700")["currency"] == "CNY"


def test_pages_and_no_cache_headers():
    page = server.stock_workspace()
    html = page.path.read_text(encoding="utf-8")
    assert "story-window-slider" in html
    assert "CS 饰品工作台" not in html
    assert server.health()["ok"] is True

    async def call_middleware(path):
        scope = {"type": "http", "method": "GET", "path": path, "headers": []}
        req = Request(scope)
        return await server.disable_static_cache(req, lambda _r: asyncio.sleep(0, result=Response("ok")))

    for path in ("/", "/stocks", "/static/stocks.js"):
        resp = asyncio.run(call_middleware(path))
        assert "no-store" in resp.headers.get("cache-control", "")


def test_export_batch_rejects_invalid_and_cleans_expired(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "EXPORTS", tmp_path)
    root = tmp_path / ".frames"
    expired, active = root / "expired", root / "active"
    expired.mkdir(parents=True)
    active.mkdir()
    old = time.time() - 3 * 60 * 60
    os.utime(expired, (old, old))
    server.cleanup_expired_frame_jobs()
    assert not expired.exists()
    assert active.exists()

    with pytest.raises(HTTPException):
        server.frame_job("not-a-uuid")
