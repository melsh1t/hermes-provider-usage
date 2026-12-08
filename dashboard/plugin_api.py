"""Provider balance/usage transport. Mounted at /api/plugins/provider-usage.

- GET /balances — fast: polza + routerai balance, day-start snapshot spend.
- GET /stats    — heavier: exact per-day usage. polza: /history/generations
  aggregation; routerai: MCP get_statement (separate read-only token).

Keys come from env (fallback: ~/.hermes/.env) and never leave this module.
"""
from __future__ import annotations

import json
import os
import time
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException

router = APIRouter()

_HERE = Path(__file__).resolve().parent
_STATE_FILE = _HERE.parent / "data" / "state.json"
_CACHE_TTL = 30.0
_STATS_TTL = 90.0
_cache: dict = {"ts": 0.0, "data": None}
_stats_cache: dict = {"ts": 0.0, "data": None}

_POLZA_KEY_VARS = [k for k in os.environ if k.startswith("HERMES_CUSTOM_POLZA_AI") and k.endswith("API_KEY")]
_RAI_KEY_VARS = [k for k in os.environ if k.startswith("HERMES_CUSTOM_ROUTERAI") and k.endswith("API_KEY")]
_RAI_MCP_VARS = ["ROUTERAI_MCP_TOKEN"] + [
    k for k in os.environ if k.startswith("HERMES_ROUTERAI_MCP") or (k.startswith("HERMES_CUSTOM_ROUTERAI") and "MCP" in k)
]

MCP_URL = "https://routerai.ru/api/v1/mcp"


def _key_from_envfile(var_prefix: str) -> str | None:
    env_path = Path(os.environ.get("HERMES_HOME", str(Path.home() / ".hermes"))) / ".env"
    try:
        for line in env_path.read_text().splitlines():
            line = line.strip()
            if line.startswith(var_prefix):
                _, _, val = line.partition("=")
                return val.strip().strip("\"'")
    except OSError:
        pass
    return None


def _get_key(prefix: str, env_vars: list[str]) -> str | None:
    for var in sorted(env_vars):
        val = os.environ.get(var)
        if val:
            return val
    return _key_from_envfile(prefix)


def _post_json(url: str, key: str, payload: dict, timeout: float = 25.0) -> dict:
    body = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=body, headers={
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    })
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        text = resp.read().decode()
    # MCP replies as SSE (event: message\ndata: {...}) or plain JSON
    for line in text.splitlines():
        if line.startswith("data:"):
            return json.loads(line[5:].strip())
    return json.loads(text)


def _fetch_json(url: str, key: str, timeout: float = 10.0) -> dict:
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode())


def _load_state() -> dict:
    try:
        return json.loads(_STATE_FILE.read_text())
    except (OSError, ValueError):
        return {}


def _save_state(state: dict) -> None:
    _STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = _STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=1))
    tmp.replace(_STATE_FILE)


def _spend_today(state: dict, name: str, balance: float) -> float:
    """Daily spend = day-start balance snapshot - current balance.
    A top-up (balance above the snapshot) re-bases the snapshot."""
    today = date.today().isoformat()
    if state.get("date") != today:
        state["date"] = today
        state["start"] = {}
    start = state.setdefault("start", {})
    if name not in start or balance > start[name]:
        start[name] = balance
        _save_state(state)
    return max(0.0, start[name] - balance)


# ---------------------------------------------------------------- balances
def _balances() -> dict:
    providers: dict[str, dict] = {}

    polza_key = _get_key("HERMES_CUSTOM_POLZA_AI", _POLZA_KEY_VARS)
    if polza_key:
        try:
            raw = _fetch_json("https://polza.ai/api/v2/balance", polza_key)
            balance = float(raw.get("available", raw.get("amount", 0)))
            providers["polza"] = {"balance": round(balance, 2), "wallet": float(raw.get("amount", 0)),
                                  "lifetime_spent": float(raw.get("spentAmount", 0))}
        except Exception as exc:  # noqa: BLE001 - surface as provider error
            providers["polza"] = {"error": str(exc)[:120]}

    rai_key = _get_key("HERMES_CUSTOM_ROUTERAI", _RAI_KEY_VARS)
    if rai_key:
        try:
            raw = _fetch_json("https://routerai.ru/api/v1/credits", rai_key)
            providers["routerai"] = {"balance": round(float(raw["data"]["credits"]), 2)}
        except Exception as exc:  # noqa: BLE001
            providers["routerai"] = {"error": str(exc)[:120]}

    state = _load_state()
    for name, info in providers.items():
        if "balance" in info:
            info["spent_today"] = round(_spend_today(state, name, info["balance"]), 2)

    return {"providers": providers, "checked_at": datetime.now().isoformat(timespec="seconds")}


# ------------------------------------------------------------- polza stats
def _polza_today(key: str) -> dict:
    """Exact today usage from the generations history (UTC day boundary)."""
    now = datetime.now(timezone.utc)
    date_from = now.replace(hour=0, minute=0, second=0, microsecond=0).isoformat().replace("+00:00", "Z")
    seen: set[str] = set()
    items: list[dict] = []
    for page in range(1, 16):  # hard cap: 15 pages x 100
        q = (f"page={page}&limit=100&sortBy=createdAt&sortOrder=desc"
             f"&dateFrom={urllib.request.quote(date_from)}&dateTo={urllib.request.quote(now.isoformat())}")
        data = _fetch_json(f"https://polza.ai/api/v1/history/generations?{q}", key, timeout=20)
        chunk = data.get("items") or data.get("data") or []
        for it in chunk:
            gid = it.get("id")
            if gid and gid in seen:
                continue
            if gid:
                seen.add(gid)
            items.append(it)
        if len(chunk) < 100:
            break

    def num(x) -> float:
        try:
            return float(x)
        except (TypeError, ValueError):
            return 0.0

    agg = {"spent": 0.0, "count": 0, "tokens_in": 0, "tokens_out": 0, "cached": 0, "reasoning": 0, "models": {}}
    for it in items:
        cost = num(it.get("cost") or it.get("clientCost"))
        if cost <= 0:
            continue
        u = it.get("usage") or {}
        model = (it.get("modelDisplayName") or it.get("model") or "unknown")
        agg["spent"] += cost
        agg["count"] += 1
        agg["tokens_in"] += int(u.get("prompt_tokens") or 0)
        agg["tokens_out"] += int(u.get("completion_tokens") or 0)
        agg["cached"] += int((u.get("prompt_tokens_details") or {}).get("cached_tokens") or 0)
        agg["reasoning"] += int((u.get("completion_tokens_details") or {}).get("reasoning_tokens") or 0)
        m = agg["models"].setdefault(model, {"cost": 0.0, "count": 0})
        m["cost"] += cost
        m["count"] += 1
    top = sorted(agg["models"].items(), key=lambda kv: -kv[1]["cost"])[:5]
    return {"spent": round(agg["spent"], 2), "count": agg["count"],
            "tokens_in": agg["tokens_in"], "tokens_out": agg["tokens_out"],
            "cached": agg["cached"], "reasoning": agg["reasoning"],
            "top_models": [{"model": m, "cost": round(s["cost"], 2), "count": s["count"]} for m, s in top]}


# --------------------------------------------------------- routerai stats
def _routerai_today(token: str) -> dict:
    """Exact today statement via MCP get_statement (cursor pagination)."""
    today = date.today().isoformat()
    agg = {"spent": 0.0, "topups": 0.0, "count": 0, "tokens_in": 0, "tokens_out": 0, "cached": 0, "models": {}}
    balance: dict = {}
    cursor = None
    for _ in range(12):  # 12 x 200 ops cap
        args: dict = {"from": today, "limit": 200}
        if cursor:
            args["cursor"] = cursor
        resp = _post_json(MCP_URL, token, {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                           "params": {"name": "get_statement", "arguments": args}})
        result = resp.get("result") or {}
        if result.get("isError"):
            raise RuntimeError((result.get("content") or [{}])[0].get("text", "MCP error")[:120])
        data = json.loads(result["content"][0]["text"])
        balance = data.get("balance") or {}
        for tx in data.get("transactions") or []:
            amount = float(tx.get("amount") or 0)
            if amount > 0:
                agg["topups"] += amount
                continue
            if amount < 0:
                agg["spent"] += -amount
            agg["count"] += 1
            t = tx.get("tokens") or {}
            agg["tokens_in"] += int(t.get("input") or 0)
            agg["tokens_out"] += int(t.get("output") or 0)
            agg["cached"] += int(t.get("cached") or 0)
            m = (tx.get("model") or {}).get("name") or "unknown"
            mm = agg["models"].setdefault(m, {"cost": 0.0, "count": 0})
            mm["cost"] += -amount
            mm["count"] += 1
        cursor = data.get("next_cursor")
        if not cursor:
            break
    top = sorted(agg["models"].items(), key=lambda kv: -kv[1]["cost"])[:5]
    return {"spent": round(agg["spent"], 2), "topups": round(agg["topups"], 2), "count": agg["count"],
            "tokens_in": agg["tokens_in"], "tokens_out": agg["tokens_out"], "cached": agg["cached"],
            "day_open": balance.get("open"), "day_close": balance.get("close"),
            "top_models": [{"model": m, "cost": round(s["cost"], 2), "count": s["count"]} for m, s in top]}


def _stats() -> dict:
    now = time.time()
    if _stats_cache["data"] is not None and now - _stats_cache["ts"] < _STATS_TTL:
        return _stats_cache["data"]

    out: dict = {}
    polza_key = _get_key("HERMES_CUSTOM_POLZA_AI", _POLZA_KEY_VARS)
    if polza_key:
        try:
            out["polza"] = _polza_today(polza_key)
        except Exception as exc:  # noqa: BLE001
            out["polza"] = {"error": str(exc)[:120]}
    rai_mcp = _get_key("ROUTERAI_MCP_TOKEN", _RAI_MCP_VARS)
    if rai_mcp:
        try:
            out["routerai"] = _routerai_today(rai_mcp)
        except Exception as exc:  # noqa: BLE001
            out["routerai"] = {"error": str(exc)[:120]}

    data = {"stats": out, "checked_at": datetime.now().isoformat(timespec="seconds")}
    _stats_cache["ts"] = now
    _stats_cache["data"] = data
    return data


@router.get("/balances")
def balances():
    now = time.time()
    if _cache["data"] is not None and now - _cache["ts"] < _CACHE_TTL:
        return _cache["data"]
    data = _balances()
    if not data["providers"]:
        raise HTTPException(404, "No provider API keys found in env or .env")
    _cache["ts"] = now
    _cache["data"] = data
    return data


@router.get("/stats")
def stats():
    try:
        data = _stats()
    except Exception as exc:  # noqa: BLE001 - never 500: surface in payload
        data = {"stats": {}, "error": str(exc)[:200], "checked_at": datetime.now().isoformat(timespec="seconds")}
    try:
        _STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        (_STATE_FILE.parent / "last_stats.json").write_text(json.dumps(data, indent=1))
    except OSError:
        pass
    return data
