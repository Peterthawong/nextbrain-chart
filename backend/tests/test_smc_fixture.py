"""The browser has its own copy of the engine; the fixture is what keeps the two the same."""
import json

from backend.scripts import smc_fixture


def test_fixture_is_what_the_engine_answers_today():
    saved = json.loads(smc_fixture.FIXTURE.read_text(encoding="utf-8"))
    assert saved == json.loads(smc_fixture.text()), "Run: python backend/scripts/smc_fixture.py, then update frontend/src/smcEngine.js"


def test_fixture_contains_every_kind_of_result():
    results = [case["expected"] for case in json.loads(smc_fixture.FIXTURE.read_text(encoding="utf-8"))]
    for key in ("swings", "structure", "fvgs", "order_blocks", "liquidity_sweeps"):
        assert sum(len(r[key]) for r in results) > 20, key
    assert {f["mitigation_status"] for r in results for f in r["fvgs"]} == {"unmitigated", "partial", "mitigated"}
    assert {f["inverted"] for r in results for f in r["fvgs"]} == {True, False}
    assert {e["type"] for r in results for e in r["structure"]} == {"BOS", "CHoCH"}
