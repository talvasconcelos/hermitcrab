"""Focused regressions for the memory CLI read surface."""

from __future__ import annotations

from pathlib import Path

from typer.testing import CliRunner

from hermitcrab.agent.memory import MemoryCategory, MemoryStore
from hermitcrab.cli.commands import app
from hermitcrab.config.loader import load_config, save_config
from hermitcrab.config.schema import Config

runner = CliRunner()


def _store(monkeypatch, tmp_path: Path) -> MemoryStore:
    config = Config.model_validate({"root": str(tmp_path)})
    config_path = tmp_path / "config.json"
    save_config(config, config_path)
    monkeypatch.setattr("hermitcrab.config.loader.get_config_path", lambda: config_path)
    return MemoryStore(load_config(config_path, strict=True).owner_identity_root_path)


def test_memory_list_shows_stored_items(monkeypatch, tmp_path) -> None:
    store = _store(monkeypatch, tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.")

    result = runner.invoke(app, ["memory", "list"])

    assert result.exit_code == 0
    assert fact.id in result.stdout
    assert "Alice lends books" in result.stdout


def test_memory_list_rejects_unknown_category(monkeypatch, tmp_path) -> None:
    _store(monkeypatch, tmp_path)

    result = runner.invoke(app, ["memory", "list", "nonsense"])

    assert result.exit_code == 1
    assert "Invalid category" in result.stdout


def test_memory_show_reports_provenance_and_version_count(monkeypatch, tmp_path) -> None:
    store = _store(monkeypatch, tmp_path)
    target = store.write_fact(
        "Alice lends books", "Alice lends books to Bob.", source="user statement"
    )
    store.write_fact(
        "Alice lends books",
        "Alice lends books to Carol.",
        corrects=target.id,
        evidence="chat 2026-11-12",
    )

    result = runner.invoke(app, ["memory", "show", target.id])

    assert result.exit_code == 0
    assert "Source: user statement" in result.stdout
    assert "Evidence: chat 2026-11-12" in result.stdout
    assert "Versions: 1" in result.stdout
    assert "Alice lends books to Carol." in result.stdout


def test_memory_show_rejects_unknown_id(monkeypatch, tmp_path) -> None:
    _store(monkeypatch, tmp_path)

    result = runner.invoke(app, ["memory", "show", "missing-id"])

    assert result.exit_code == 1
    assert "not found" in result.stdout


def test_memory_undo_restores_the_prior_value(monkeypatch, tmp_path) -> None:
    store = _store(monkeypatch, tmp_path)
    target = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    store.write_fact("Alice lends books", "Alice lends books to Carol.", corrects=target.id)

    result = runner.invoke(app, ["memory", "undo", target.id])

    assert result.exit_code == 0
    [restored] = MemoryStore(store.workspace).read_memory(MemoryCategory.FACTS, id=target.id)
    assert restored.content == "Alice lends books to Bob."


def test_memory_undo_without_versions_fails(monkeypatch, tmp_path) -> None:
    store = _store(monkeypatch, tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.")

    result = runner.invoke(app, ["memory", "undo", fact.id])

    assert result.exit_code == 1
    assert "No stored versions" in result.stdout
