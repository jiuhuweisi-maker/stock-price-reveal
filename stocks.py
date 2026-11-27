"""Public stock search and daily OHLC history for the local workspace."""
import json
import re
from datetime import date, datetime, timedelta, timezone
from math import isfinite
from urllib.error import HTTPError
from urllib.parse import quote as url_quote, urlencode
from urllib.request import Request, urlopen

from fastapi import APIRouter, HTTPException, Query

router = APIRouter(prefix="/api/stocks")
MARKETS = {
    "0": ("深市 / 北交所", "CNY"), "1": ("沪市", "CNY"),
    "105": ("纳斯达克", "USD"), "106": ("纽交所", "USD"),
    "107": ("美国交易所", "USD"), "116": ("港股", "HKD"),
}
STOCK_ID = r"(?:0|1)\.[0-9]{6}|116\.[0-9]{5}|(?:105|106|107)\.[A-Z0-9][A-Z0-9.-]{0,19}"


def fetch_json(url, params, source, referer):
    request = Request(url + "?" + urlencode(params, safe=","), headers={
        "User-Agent": "Mozilla/5.0", "Referer": referer,
        "Accept": "application/json",
    })
    for attempt in range(2):
        try:
            with urlopen(request, timeout=8) as response:
                return json.load(response)
        except (OSError, ValueError) as exc:
            transient = isinstance(exc, OSError) and (
                not isinstance(exc, HTTPError) or exc.code in (502, 503, 504)
            )
            if attempt or not transient:
                raise HTTPException(502, f"{source}暂未响应，请稍后重试。") from exc


def market_details(stock_id):
    market, code = stock_id.split(".", 1)
    exchange, currency = MARKETS[market]
    if market == "116" and code.startswith("8"):
        currency = "CNY"
    return {"id": stock_id, "code": code, "exchange": exchange, "currency": currency}


@router.get("/search")
def search(q: str = Query(min_length=1, max_length=80)):
    q = q.strip().upper()
    if not q:
        return {"matches": [], "automatic_id": None}
    payload = fetch_json("https://searchapi.eastmoney.com/api/suggest/get",
                         {"input": q, "type": 14, "count": 30},
                         "东方财富", "https://quote.eastmoney.com/")
    table = payload.get("QuotationCodeTable")
    if not isinstance(table, dict):
        raise HTTPException(502, "东方财富的股票搜索暂不可用，请稍后重试。")
    matches = {}
    for item in table.get("Data") or []:
        stock_id = item.get("QuoteID", "")
        if not re.fullmatch(STOCK_ID, stock_id):
            continue
        kind = item.get("Classify")
        exchange = item.get("SecurityTypeName", "")
        if kind not in {"AStock", "HK", "UsStock"} and exchange != "京A":
            continue
        matches[stock_id] = {
            **market_details(stock_id), "name": item["Name"],
            "exchange": exchange if exchange != "美股" else MARKETS[stock_id.split(".")[0]][0],
        }
    ranked = sorted(matches.values(), key=lambda row: q not in {row["name"].upper(), row["code"]})
    exact = [row for row in ranked if q in {row["name"].upper(), row["code"]}]
    automatic = exact or ranked
    return {"matches": ranked[:12], "automatic": automatic[0] if len(automatic) == 1 else None}


def tencent_symbol(stock_id):
    market, code = stock_id.split(".", 1)
    if market == "0":
        return ("bj" if code.startswith(("4", "8", "92")) else "sz") + code
    if market == "1":
        return "sh" + code
    if market == "116":
        return "hk" + code
    suffix = {"105": "OQ", "106": "N", "107": "AM"}[market]
    return f"us{code}.{suffix}"


def tencent_history_page(symbol, endpoint, price_key, end):
    adjustment = "qfq" if price_key == "qfqday" else ""
    payload = fetch_json(f"https://proxy.finance.qq.com/ifzqgtimg/appstock/app/{endpoint}/get",
                         {"param": f"{symbol},day,,{end},1500,{adjustment}"},
                         "腾讯财经", "https://gu.qq.com/")
    if payload.get("code") != 0:
        raise HTTPException(502, "腾讯财经未能完成历史日线查询，请稍后重试。")
    table = payload.get("data")
    data = table.get(symbol, {}) if isinstance(table, dict) else {}
    if price_key == "qfqday" and data.get("day") and not data.get(price_key):
        raise HTTPException(422, "腾讯财经未返回完整的前复权日线，可切换不复权查询。")
    rows = {}
    for line in data.get(price_key) or []:
        try:
            day, *fields = line[:6]
            values = [float(value) for value in fields]
            parsed = date.fromisoformat(day)
            if not isinstance(line, list) or len(values) != 5 or not all(map(isfinite, values)):
                raise ValueError("invalid quote row")
        except (TypeError, ValueError) as exc:
            raise HTTPException(502, "腾讯财经返回了不完整的日线，请稍后重试。") from exc
        rows[parsed] = [parsed.isoformat(), *values]
    return rows, (data.get("qt") or {}).get(symbol) or []


def yahoo_history(details):
    symbol = url_quote(details["code"].replace(".", "-"), safe="")
    origin = "https://finance.yahoo.com/"
    payload = fetch_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}", {
        "period1": -2208988800,  # 1900-01-01 UTC
        "period2": int(datetime.now(timezone.utc).timestamp()),
        "interval": "1d", "events": "history",
    }, "Yahoo Finance", origin)
    try:
        result = payload["chart"]["result"][0]
        meta = result["meta"]
        if meta["dataGranularity"] != "1d" or meta["currency"] != "USD":
            raise ValueError("unexpected interval or currency")
        timestamps = result["timestamp"]
        series = result["indicators"]["quote"][0]
        columns = [series[key] for key in ("open", "close", "high", "low", "volume")]
        rows = {}
        incomplete = 0
        for stamp, *values in zip(timestamps, *columns, strict=True):
            if any(value is None or not isfinite(value) for value in values):
                incomplete += 1
                continue
            trading_day = datetime.fromtimestamp(stamp, timezone.utc).date().isoformat()
            rows[trading_day] = [trading_day, *values]
        if not rows:
            raise ValueError("no complete quote rows")
    except (IndexError, KeyError, OSError, TypeError, ValueError) as exc:
        raise HTTPException(502, "Yahoo Finance 暂未返回可用的美股日线。") from exc
    coverage_note = "已读取 Yahoo Finance 可查日线，历史价格按拆股调整，未计现金股息。"
    if incomplete:
        coverage_note += f" 数据源有 {incomplete} 条缺字段记录，未补造。"
    first_trade = meta.get("firstTradeDate")
    if isinstance(first_trade, int):
        listing = datetime.fromtimestamp(first_trade, timezone.utc).date().isoformat()
        if min(rows) > listing:
            coverage_note += f" 数据源所列首个交易日为 {listing}，早期资料未覆盖。"
    return {
        **details, "name": meta.get("shortName") or details["code"],
        "precision": 4, "adjustment_available": False, "adjusted": False,
        "source": "Yahoo Finance", "source_url": f"{origin}quote/{symbol}/history/",
        "price_basis": "拆股调整",
        "rows": [rows[day] for day in sorted(rows)], "coverage_note": coverage_note,
    }


@router.get("/history/{stock_id}")
def history(stock_id: str, adjusted: bool = False):
    if not re.fullmatch(STOCK_ID, stock_id):
        raise HTTPException(400, "股票代码格式无效。")
    symbol = tencent_symbol(stock_id)
    details = market_details(stock_id)
    adjustment_available = symbol.startswith(("sh", "sz", "hk"))
    if adjusted and not adjustment_available:
        raise HTTPException(400, "该市场当前不支持切换前复权。")
    if symbol.startswith("us"):
        try:
            return yahoo_history(details)
        except HTTPException:
            # Keep the fallback entirely in Tencent's own price basis.
            pass
    endpoint = "hkfqkline" if adjusted and symbol.startswith("hk") else "newfqkline"
    price_key = "qfqday" if adjusted else "day"
    rows, quote = tencent_history_page(symbol, endpoint, price_key, "")
    if not rows:
        if adjusted:
            raise HTTPException(422, "腾讯财经未返回这只股票的前复权日线。")
        raise HTTPException(404, "行情源没有返回可用的日线数据。")

    # The upstream page size varies by market and adjustment. Only an empty
    # earlier page confirms the start of the history available from this source.
    earliest = min(rows)
    while earliest > date.min:
        end = earliest - timedelta(days=1)
        page, _ = tencent_history_page(symbol, endpoint, price_key, end.isoformat())
        if not page:
            break
        if max(page) > end:
            raise HTTPException(502, "腾讯财经返回的历史日线分页日期异常，请稍后重试。")
        rows.update(page)
        earliest = min(page)

    precision = 3 if details["exchange"] == "港股" else 2
    coverage_note = "已读取腾讯财经可查的全部日线，最早日期以数据源覆盖为准。"
    if symbol.startswith("us"):
        coverage_note = "Yahoo Finance 暂不可用，已改用腾讯财经可查日线。更早期间可能缺失。"
    return {
        **details, "name": quote[1] if len(quote) > 1 else details["code"],
        "precision": precision, "adjustment_available": adjustment_available,
        "adjusted": adjusted, "rows": [rows[day] for day in sorted(rows)],
        "source": "腾讯财经", "source_url": "https://gu.qq.com/",
        "price_basis": "前复权" if adjusted else "不复权", "coverage_note": coverage_note,
    }
