"""Who pays for an explanation, and when the charge is given back."""
import ai_store
import pytest
from fastapi import HTTPException


def test_engine_output_is_accepted_for_explanation(explain, llm):
    """Contract between /api/smc/analyze, the browser and /api/ai/analyze."""
    res = explain()
    assert res.status_code == 200
    body = res.json()
    assert body["analysis"] == "answer 1"
    assert (body["charged_source"], body["quota_remaining"]) == ("free_quota", 14)
    assert len(llm.prompts) == 1


def test_cached_answer_is_free(explain, llm):
    explain()
    again = explain().json()
    assert again["cached"] is True
    assert (again["charged_source"], again["quota_remaining"]) == ("cache", 14)
    assert len(llm.prompts) == 1


def test_purchased_credit_is_used_before_free_quota(explain, llm, buy):
    buy("user-1")
    body = explain().json()
    assert (body["charged_source"], body["credit_balance"], body["quota_remaining"]) == ("credit", 59, 15)


FAILURES = [HTTPException(status_code=502, detail="down"), RuntimeError("boom")]


@pytest.mark.parametrize("error", FAILURES, ids=["provider error", "unexpected error"])
def test_failed_ai_call_returns_the_credit(explain, llm, buy, error):
    buy("user-1")
    llm.error = error
    assert explain().status_code == 502
    assert ai_store.get_balance("user-1") == 60


@pytest.mark.parametrize("error", FAILURES, ids=["provider error", "unexpected error"])
def test_failed_ai_call_returns_the_free_quota(client, explain, llm, error):
    llm.error = error
    assert explain().status_code == 502
    assert client.get("/api/ai/quota?client_id=user-1").json()["quota_remaining"] == 15


def test_free_quota_stops_at_15(explain, llm, engine_result):
    start = engine_result["last_candle_timestamp"]
    codes = [
        explain(structure={**engine_result, "last_candle_timestamp": start + i * 900_000}).status_code
        for i in range(16)
    ]
    assert codes == [200] * 15 + [429]
    assert len(llm.prompts) == 15


def test_unconfigured_ai_does_not_charge(client, explain, llm, monkeypatch):
    monkeypatch.delenv("DEEPSEEK_API_KEY")
    for name in ("ANTHROPIC_API_KEY", "GEMINI_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    assert explain().status_code == 503
    assert client.get("/api/ai/quota?client_id=user-1").json()["quota_remaining"] == 15


def test_candles_can_replace_the_structure(client, llm, candles):
    res = client.post("/api/ai/analyze", json={
        "symbol": "binance:BTCUSDT", "timeframe": "15", "candles": candles, "client_id": "user-1",
    })
    assert res.status_code == 200
    assert res.json()["last_candle_timestamp"] == candles[-1]["time"]


def test_answers_for_smc_and_ict_are_separate(explain, llm):
    explain(mode="smc")
    assert explain(mode="ict").json()["cached"] is False


def test_cached_answer_expires(explain, llm, monkeypatch):
    explain()
    now = ai_store.time.time()
    monkeypatch.setattr(ai_store.time, "time", lambda: now + 16 * 60)
    assert explain().json()["cached"] is False
