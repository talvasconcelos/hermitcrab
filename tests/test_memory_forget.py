"""Regressions for forget/restore: hide a fact, keep the file, allow undo."""

from __future__ import annotations

from pathlib import Path

import pytest

from hermitcrab.agent.memory import MemoryCategory, MemoryStore, TaskStatus


def _ledger(tmp_path) -> str:
    return (tmp_path / "memory" / "forgotten.md").read_text(encoding="utf-8")


def test_forget_hides_a_fact_from_every_read_path_but_keeps_the_file(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.", source="user statement")
    original_bytes = fact.file_path.read_bytes()

    assert store.delete_memory(MemoryCategory.FACTS, fact.id)

    forgotten_file = tmp_path / "memory" / "facts" / "forgotten" / fact.file_path.name
    assert not fact.file_path.exists()
    assert forgotten_file.read_bytes() == original_bytes
    assert store.read_memory(MemoryCategory.FACTS) == []
    assert store.search_memory("Alice lends books") == []
    assert store.list_memories() == []
    assert store.get_relevant_context("Alice lends books") == ""

    ledger = _ledger(tmp_path)
    assert fact.id in ledger
    assert "alice lends books" in ledger
    assert "facts" in ledger
    assert store._content_fingerprint(fact.content) in ledger


def test_restore_returns_the_same_id_and_clears_the_tombstone(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    store.delete_memory(MemoryCategory.FACTS, fact.id)

    restored = MemoryStore(tmp_path).restore_memory(fact.id)

    assert restored is not None
    assert restored.id == fact.id
    assert restored.title == fact.title
    assert restored.content == fact.content
    assert restored.file_path.exists()
    assert "forgotten" not in str(restored.file_path)
    assert [item.id for item in store.read_memory(MemoryCategory.FACTS)] == [fact.id]
    assert fact.id not in _ledger(tmp_path)


def test_restore_of_an_unknown_id_returns_none(tmp_path) -> None:
    store = MemoryStore(tmp_path)

    assert store.restore_memory("missing-id") is None


def test_forget_still_refuses_decisions_and_reflections(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    decision = store.write_decision("Use markdown", "Memory stays markdown on disk.")
    reflection = store.write_reflection("Weekly note", "A short reflection.")

    with pytest.raises(ValueError, match="Decisions are immutable"):
        store.delete_memory(MemoryCategory.DECISIONS, decision.id)
    with pytest.raises(ValueError, match="Reflections are append-only"):
        store.delete_memory(MemoryCategory.REFLECTIONS, reflection.id)


def test_write_fact_refuses_forgotten_content_and_names_the_id(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    store.delete_memory(MemoryCategory.FACTS, fact.id)

    with pytest.raises(ValueError, match=f"id={fact.id}"):
        store.write_fact("Alice lends books", "Alice lends books to Bob.")

    assert store.read_memory(MemoryCategory.FACTS) == []
    audit = (tmp_path / "logs" / "audit.jsonl").read_text(encoding="utf-8")
    assert "memory.write_blocked_forgotten" in audit
    assert fact.id in audit


def test_resurrection_guard_blocks_only_exact_normalized_content(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    store.delete_memory(MemoryCategory.FACTS, fact.id)

    store.write_fact("Bob lends books", "Bob lends books to Alice.")
    store.write_fact("Alice lends books", "Alice lends books to Carol.")
    store.write_fact("Alice and coffee", "Alice does not like coffee.")
    assert len(store.read_memory(MemoryCategory.FACTS)) == 3

    with pytest.raises(ValueError, match="Content was forgotten"):
        store.write_fact("Alice lends books", "  alice LENDS books to   Bob. ")


def test_removing_the_ledger_row_re_enables_the_content(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    store.delete_memory(MemoryCategory.FACTS, fact.id)
    ledger_path = store.forgotten_ledger_path()
    kept = [
        line
        for line in ledger_path.read_text(encoding="utf-8").splitlines(keepends=True)
        if fact.id not in line
    ]
    ledger_path.write_text("".join(kept), encoding="utf-8")

    rewritten = store.write_fact("Alice lends books", "Alice lends books to Bob.")

    assert rewritten.content == "Alice lends books to Bob."
    assert [item.id for item in store.read_memory(MemoryCategory.FACTS)] == [rewritten.id]


def test_forget_removes_the_tombstone_when_the_move_fails(tmp_path, monkeypatch) -> None:
    store = MemoryStore(tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.")

    def fail_rename(self, target):
        raise OSError("disk full")

    monkeypatch.setattr(Path, "rename", fail_rename)
    with pytest.raises(OSError, match="disk full"):
        store.delete_memory(MemoryCategory.FACTS, fact.id)
    monkeypatch.undo()

    assert fact.file_path.exists()
    assert [item.id for item in store.read_memory(MemoryCategory.FACTS)] == [fact.id]
    assert fact.id not in _ledger(tmp_path)
    assert store.write_fact("Alice lends books", "Alice lends books to Bob.").id == fact.id


def test_restore_refuses_to_overwrite_an_active_fact(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    store.delete_memory(MemoryCategory.FACTS, fact.id)
    forgotten_file = tmp_path / "memory" / "facts" / "forgotten" / fact.file_path.name
    squatter = tmp_path / "memory" / "facts" / fact.file_path.name
    squatter.write_bytes(forgotten_file.read_bytes())

    with pytest.raises(ValueError, match="already exists"):
        store.restore_memory(fact.id)

    assert squatter.exists()
    assert forgotten_file.exists()
    assert fact.id in _ledger(tmp_path)


def test_forget_leaves_completed_task_archiving_alone(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    task = store.write_task("Book flights", "Book the flights for the offsite.", assignee="owner")
    store.update_task_status(task.id, TaskStatus.DONE)

    assert store.delete_memory(MemoryCategory.TASKS, task.id)

    archived = tmp_path / "memory" / "tasks" / "archived" / task.file_path.name
    assert archived.exists()
    assert not store.forgotten_ledger_path().exists()
