"""Restore rehearsal with the real scripts: back up, restore elsewhere, compare."""
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

import ai_store
import auth
import credit_jobs
import db
import limits
import pytest
from conftest import balance, signed_in, spend, uid

pytestmark = pytest.mark.postgres
SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"


def run(*args, **env):
    return subprocess.run([str(a) for a in args], env={**os.environ, **env}, capture_output=True, text=True, timeout=60)


@pytest.fixture
def target():
    """A second, empty database next to the test database."""
    import psycopg
    url = os.environ["DATABASE_URL"]
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("DROP DATABASE IF EXISTS restored_test WITH (FORCE)")
        conn.execute("CREATE DATABASE restored_test")
    yield urlsplit(url)._replace(path="/restored_test").geturl()
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("DROP DATABASE IF EXISTS restored_test WITH (FORCE)")


def count_tables(url):
    import psycopg
    with psycopg.connect(url) as conn:
        return conn.execute("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'").fetchone()[0]


@pytest.fixture
def backup(tmp_path, buy):
    buy("user-1")
    spend(uid("user-1"), "key-1")
    credit_jobs.finish("key-1", "question-key-1", {"analysis": "x"})
    spend(uid("user-1"), "key-2")  # still being answered when the backup is made
    ai_store.cache_set("k", {"analysis": "x"})
    limits.free_reserve({"ip:203.0.113.1": 60, limits.EVERYONE: 500})
    key = tmp_path / "key.txt"
    made = run("age-keygen", "-o", key)
    recipient = made.stderr.split()[-1]
    done = run(SCRIPTS / "backup_db.sh", tmp_path / "out", BACKUP_AGE_RECIPIENT=recipient)
    assert done.returncode == 0, done.stderr
    return Path(done.stdout.strip()), key


def test_restored_database_has_the_same_money_and_keeps_working(backup, target, client, monkeypatch):
    file, key = backup
    assert b"user-1@example.test" not in file.read_bytes()
    before = run(sys.executable, SCRIPTS / "db_report.py")
    restored = run(SCRIPTS / "restore_db.sh", file, key, TARGET_DATABASE_URL=target)
    assert restored.returncode == 0, restored.stderr
    after = run(sys.executable, SCRIPTS / "db_report.py", DATABASE_URL=target)
    assert (before.returncode, after.returncode) == (0, 0)
    assert before.stdout == after.stdout

    user_id, old_session = uid("user-1"), signed_in("user-1")
    db.close()
    monkeypatch.setenv("DATABASE_URL", target)
    assert ai_store.get_balance(user_id) == 58
    monkeypatch.setattr(credit_jobs, "STALE_SECONDS", 0)
    assert credit_jobs.refund_stale() == 1
    assert ai_store.get_balance(user_id) == 59
    assert spend(user_id, "key-3")
    assert ai_store.get_balance(user_id) == 58
    with db.connect() as conn:  # addresses are deleted after a few days, so they must not live on in backups
        assert conn.execute("SELECT COUNT(*) AS n FROM usage_counters").fetchone()["n"] == 0
    # Sessions are not in the backup. Signing in again finds the same account.
    assert client.get("/api/me", headers=old_session).status_code == 401
    token, _ = auth.sign_in("google-user-1", "user-1@example.test")
    assert auth.find_user(token)["id"] == user_id


def test_restore_refuses_a_database_that_is_in_use(backup):
    file, key = backup
    res = run(SCRIPTS / "restore_db.sh", file, key, TARGET_DATABASE_URL=os.environ["DATABASE_URL"])
    assert res.returncode != 0
    assert "already has" in res.stderr
    assert balance("user-1") == 58


def test_damaged_backup_restores_nothing(backup, target):
    file, key = backup
    file.write_bytes(file.read_bytes()[:-20])
    assert run(SCRIPTS / "restore_db.sh", file, key, TARGET_DATABASE_URL=target).returncode != 0
    assert count_tables(target) == 0


def test_report_changes_nothing(target):
    """Creating tables here would make restore_db.sh refuse the database."""
    res = run(sys.executable, SCRIPTS / "db_report.py", DATABASE_URL=target)
    assert res.returncode != 0
    assert "Traceback" not in res.stderr
    assert count_tables(target) == 0


def test_failed_backup_leaves_no_file(tmp_path):
    res = run(SCRIPTS / "backup_db.sh", tmp_path / "out", DATABASE_URL="postgresql://127.0.0.1:1/x",
              BACKUP_AGE_RECIPIENT="age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p")
    assert res.returncode != 0
    assert list((tmp_path / "out").iterdir()) == []


@pytest.mark.parametrize("tool", ["pg_dump", "pg_restore"])
def test_other_tool_version_is_refused(backup, target, tmp_path, tool):
    """A newer pg_restore fails half way; say so before starting."""
    file, key = backup
    fake = tmp_path / "bin" / tool
    fake.parent.mkdir()
    fake.write_text(f"#!/bin/sh\necho '{tool} (PostgreSQL) 99.1'\n")
    fake.chmod(0o755)
    path = {"PATH": f"{fake.parent}:{os.environ['PATH']}"}
    if tool == "pg_dump":
        res = run(SCRIPTS / "backup_db.sh", tmp_path / "other", BACKUP_AGE_RECIPIENT="age1unused", **path)
    else:
        res = run(SCRIPTS / "restore_db.sh", file, key, TARGET_DATABASE_URL=target, **path)
    assert res.returncode != 0
    assert "version 99" in res.stderr
