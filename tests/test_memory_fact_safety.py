"""Regressions for fact safety: distinct facts survive, corrections are explicit."""

from __future__ import annotations

import pytest

from hermitcrab.agent.memory import MemoryCategory, MemoryStore
from hermitcrab.agent.tools.memory import _format_memory_items


def _fact_contents(store: MemoryStore) -> list[str]:
    return sorted(item.content for item in store.read_memory(MemoryCategory.FACTS))


def test_reversed_relationship_creates_two_facts(tmp_path) -> None:
    store = MemoryStore(tmp_path)

    store.write_fact("Alice lends books", "Alice lends books to Bob.")
    store.write_fact("Bob lends books", "Bob lends books to Alice.")

    assert _fact_contents(store) == [
        "Alice lends books to Bob.",
        "Bob lends books to Alice.",
    ]


def test_negation_is_not_treated_as_a_duplicate(tmp_path) -> None:
    store = MemoryStore(tmp_path)

    store.write_fact("Alice and coffee", "Alice likes coffee.")
    store.write_fact("Alice and coffee now", "Alice does not like coffee.")

    assert len(store.read_memory(MemoryCategory.FACTS)) == 2


def test_same_predicate_with_distinct_people_is_preserved(tmp_path) -> None:
    store = MemoryStore(tmp_path)

    store.write_fact("Alice manages Bob", "Alice manages Bob.")
    store.write_fact("Alice manages Carol", "Alice manages Carol.")

    assert len(store.read_memory(MemoryCategory.FACTS)) == 2


def test_exact_duplicate_is_reused_without_a_second_file(tmp_path) -> None:
    store = MemoryStore(tmp_path)

    first = store.write_fact("Team standup", "Standup is at 09:30 on weekdays.")
    second = store.write_fact("Team standup", "Standup is at 09:30 on weekdays.  ")

    assert second.id == first.id
    assert second.metadata["_write_action"] == "reused_existing"
    assert len(store.read_memory(MemoryCategory.FACTS)) == 1


def test_correction_requires_an_explicit_target_and_preserves_other_facts(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    target = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    unrelated = store.write_fact("Bob's birthday", "Bob's birthday is in May.")

    corrected = store.write_fact(
        "Alice lends books",
        "Alice lends books to Carol.",
        corrects=target.id,
    )

    assert corrected.id == target.id
    assert corrected.metadata["_write_action"] == "updated_existing"
    assert corrected.metadata["corrects"] == target.id
    items = store.read_memory(MemoryCategory.FACTS)
    assert len(items) == 2
    contents = {item.content for item in items}
    assert contents == {"Alice lends books to Carol.", "Bob's birthday is in May."}
    assert any(item.id == unrelated.id for item in items)
    assert corrected.metadata["_file_path"] == target.metadata["_file_path"]


def test_correction_by_exact_title_is_supported(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    store.write_fact("Alice lends books", "Alice lends books to Bob.")

    corrected = store.write_fact(
        "Alice lends books",
        "Alice lends books to Carol.",
        corrects="Alice lends books",
    )

    assert corrected.content == "Alice lends books to Carol."
    assert len(store.read_memory(MemoryCategory.FACTS)) == 1


def test_unknown_correction_target_raises_instead_of_overwriting(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    store.write_fact("Alice lends books", "Alice lends books to Bob.")

    with pytest.raises(ValueError, match="No fact matched correction target"):
        store.write_fact("Alice lends books", "Alice lends books to Carol.", corrects="missing-id")

    assert _fact_contents(store) == ["Alice lends books to Bob."]


def test_fact_confidence_survives_a_write_read_round_trip(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    store.write_fact(
        "User timezone",
        "The user lives in Europe/Lisbon.",
        confidence=0.8,
        source="user statement",
    )

    reloaded = MemoryStore(tmp_path)
    [item] = reloaded.read_memory(MemoryCategory.FACTS)

    assert item.metadata["confidence"] == pytest.approx(0.8)
    assert item.metadata["source"] == "user statement"


def test_fact_provenance_round_trips_and_is_rendered(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    target = store.write_fact(
        "Alice lends books",
        "Alice lends books to Bob.",
        source="user statement",
        evidence="chat 2026-11-10",
    )
    store.write_fact(
        "Alice lends books",
        "Alice lends books to Carol.",
        corrects=target.id,
        evidence="chat 2026-11-12",
    )

    [reloaded] = MemoryStore(tmp_path).read_memory(MemoryCategory.FACTS)

    assert reloaded.metadata["source"] == "user statement"
    assert reloaded.metadata["evidence"] == "chat 2026-11-12"
    assert reloaded.metadata["corrects"] == target.id

    tool_output = _format_memory_items([reloaded])
    assert "Source: user statement" in tool_output
    assert "Evidence: chat 2026-11-12" in tool_output
    assert f"Corrects: {reloaded.id}" in tool_output
    assert f"Updated: {reloaded.updated_at.strftime('%Y-%m-%d')}" in tool_output

    context_output = store._format_memory_item(reloaded, MemoryCategory.FACTS)
    assert "Source: user statement" in context_output
    assert "Evidence: chat 2026-11-12" in context_output
    assert f"Corrects: {reloaded.id}" in context_output


def test_correction_snapshots_the_prior_fact_and_restores_it_byte_for_byte(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    target = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    original_bytes = target.file_path.read_bytes()

    store.write_fact("Alice lends books", "Alice lends books to Carol.", corrects=target.id)

    versions = store.list_versions(target.id)
    assert len(versions) == 1
    assert versions[0].read_bytes() == original_bytes
    assert target.file_path.read_bytes() != original_bytes

    restored = store.restore_version(target.id)

    assert restored is not None
    assert restored.id == target.id
    assert restored.content == "Alice lends books to Bob."
    assert target.file_path.read_bytes() == original_bytes


def test_correction_leaves_neighbouring_facts_untouched(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    target = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    reversed_fact = store.write_fact("Bob lends books", "Bob lends books to Alice.")
    negated_fact = store.write_fact("Alice and coffee", "Alice does not like coffee.")
    reversed_bytes = reversed_fact.file_path.read_bytes()
    negated_bytes = negated_fact.file_path.read_bytes()

    store.write_fact("Alice lends books", "Alice lends books to Carol.", corrects=target.id)

    assert reversed_fact.file_path.read_bytes() == reversed_bytes
    assert negated_fact.file_path.read_bytes() == negated_bytes
    assert len(store.list_versions(target.id)) == 1
    assert store.list_versions(reversed_fact.id) == []


def test_restore_version_snapshots_the_value_it_displaces(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    target = store.write_fact("Alice lends books", "Alice lends books to Bob.")
    corrected = store.write_fact(
        "Alice lends books", "Alice lends books to Carol.", corrects=target.id
    )
    corrected_bytes = corrected.file_path.read_bytes()

    store.restore_version(target.id)

    versions = store.list_versions(target.id)
    assert len(versions) == 2
    assert corrected_bytes in [path.read_bytes() for path in versions]

    again = store.restore_version(target.id)

    assert again is not None
    assert again.content == "Alice lends books to Carol."


def test_restore_version_rejects_missing_snapshot(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    fact = store.write_fact("Alice lends books", "Alice lends books to Bob.")

    with pytest.raises(ValueError, match="No stored versions"):
        store.restore_version(fact.id)

    store.write_fact("Alice lends books", "Alice lends books to Carol.", corrects=fact.id)

    with pytest.raises(ValueError, match="No stored version"):
        store.restore_version(fact.id, "missing.md")


def test_fact_confidence_is_clamped_on_write(tmp_path) -> None:
    store = MemoryStore(tmp_path)
    store.write_fact("Odd confidence", "An overconfident fact.", confidence=3.5)

    [item] = MemoryStore(tmp_path).read_memory(MemoryCategory.FACTS)

    assert item.metadata["confidence"] == 1.0
