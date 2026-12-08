"""Provider balance/daily-spend transport. Mounted at /api/plugins/provider-usage.

Reads API keys from env (fallback: ~/.hermes/.env), polls provider balance
endpoints with a short in-process cache, and tracks a per-day spend snapshot
in data/state.json. Keys never leave this module.
"""
from __future__ import annotations

import json
import os
import time
import urllib.request
from datetime import date, datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException

router = APIRouter()

_HERE = Path(__file__).resolve().parent
_STATE_FILE = _HERE.parent / "data" / "state.json"
_CACHE_TTL = 30.0
_cache: dict = {"ts": 0.0, "data": None}

_POLZA_KEY_VARS = [k for k in os.environ if k.startswith("HERMES_CUSTOM_POLZA_AI") and k.endswith("API_KEY")]
_RAI_KEY_VARS = [k for k in os.environ if k.startswith("HERMES_CUSTOM_ROUTERAI") and k.endswith("API_KEY")]


def _key_from_envfile(var_prefix: str) -> str | None:
    """Fallback: read a key directly from the hermes .env when the gateway
    process was started without it exported."""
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


def collect() -> dict:
    now = time.time()
    if _cache["data"] is not None and now - _cache["ts"] < _CACHE_TTL:
        return _cache["data"]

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
            balance = float(raw["data"]["credits"])
            providers["routerai"] = {"balance": round(balance, 2)}
        except Exception as exc:  # noqa: BLE001
            providers["routerai"] = {"error": str(exc)[:120]}

    state = _load_state()
    for name, info in providers.items():
        if "balance" in info:
            info["spent_today"] = round(_spend_today(state, name, info["balance"]), 2)

    data = {"providers": providers, "checked_at": datetime.now().isoformat(timespec="seconds")}
    _cache["ts"] = now
    _cache["data"] = data
    return data


@router.get("/balances")
def balances():
    data = collect()
    if not data["providers"]:
        raise HTTPException(404, "No provider API keys found in env or .env")
    return data
