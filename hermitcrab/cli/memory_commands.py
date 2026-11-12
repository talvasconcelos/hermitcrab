"""Memory CLI commands: inspect what the assistant remembers and undo a correction."""

from __future__ import annotations

import typer
from rich.console import Console

from hermitcrab.agent.memory import MemoryCategory, MemoryItem, MemoryStore
from hermitcrab.cli.config_helpers import load_runtime_config

memory_app = typer.Typer(help="Inspect and undo long-term memory")
console = Console()


def build_memory_store() -> MemoryStore:
    """Build the memory store for the owner's identity root."""
    config = load_runtime_config()
    return MemoryStore(config.owner_identity_root_path)


def _find_item(store: MemoryStore, id: str) -> MemoryItem | None:
    """Find a memory item by id across every category."""
    for item in store.list_memories(include_archived=True):
        if item.id == id:
            return item
    return None


@memory_app.command("list")
def memory_list(
    category: str = typer.Argument("", help="Optional category to list"),
    limit: int = typer.Option(0, "--limit", "-l", help="Maximum items to show (0 = all)"),
):
    """List memory items."""
    store = build_memory_store()
    try:
        items = store.list_memories(category or None)
    except ValueError as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(1) from exc

    if not items:
        console.print("No memory items found.")
        return
    if limit > 0:
        items = items[:limit]

    for item in items:
        console.print(
            f"[cyan]{item.id}[/cyan] [{item.category.value}] {item.title} "
            f"(updated {item.updated_at.strftime('%Y-%m-%d')})"
        )


@memory_app.command("show")
def memory_show(id: str = typer.Argument(..., help="Memory item id")):
    """Show one memory item with its provenance and version count."""
    store = build_memory_store()
    item = _find_item(store, id)
    if item is None:
        console.print(f"[red]Memory item not found: {id}[/red]")
        raise typer.Exit(1)

    console.print(f"[bold]{item.title}[/bold]")
    console.print(f"Id: {item.id}")
    console.print(f"Category: {item.category.value}")
    console.print(f"Created: {item.created_at.strftime('%Y-%m-%d %H:%M')}")
    console.print(f"Updated: {item.updated_at.strftime('%Y-%m-%d %H:%M')}")
    for label, key in (
        ("Source", "source"),
        ("Evidence", "evidence"),
        ("Corrects", "corrects"),
        ("Confidence", "confidence"),
    ):
        if item.metadata.get(key) is not None:
            console.print(f"{label}: {item.metadata[key]}")
    console.print(f"Versions: {len(store.list_versions(item.id))}")
    console.print(f"File: {item.file_path}")
    console.print()
    console.print(item.content)


@memory_app.command("undo")
def memory_undo(id: str = typer.Argument(..., help="Memory item id")):
    """Restore the most recent stored version of a fact."""
    store = build_memory_store()
    try:
        restored = store.restore_version(id)
    except ValueError as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(1) from exc

    if restored is None:
        console.print(f"[red]Could not restore {id}[/red]")
        raise typer.Exit(1)
    console.print(f"[green]Restored[/green] {restored.id}: {restored.title}")
    console.print(f"Updated: {restored.updated_at.strftime('%Y-%m-%d %H:%M')}")


@memory_app.command("forget")
def memory_forget(id: str = typer.Argument(..., help="Memory item id")):
    """Hide a fact from the assistant. The file is moved aside, not purged."""
    store = build_memory_store()
    item = _find_item(store, id)
    if item is None:
        console.print(f"[red]Memory item not found: {id}[/red]")
        raise typer.Exit(1)
    if item.category != MemoryCategory.FACTS:
        console.print(
            f"[red]Only facts can be forgotten. {item.category.value} items keep their "
            "normal lifecycle.[/red]"
        )
        raise typer.Exit(1)

    if not store.delete_memory(item.category, id):
        console.print(f"[red]Could not forget {id}[/red]")
        raise typer.Exit(1)

    console.print(f"[green]Forgotten[/green] {item.id}: {item.title}")
    console.print("The file is kept under facts/forgotten/ and will not be re-created.")
    console.print(f"Undo with: hermitcrab memory restore {item.id}")


@memory_app.command("restore")
def memory_restore(id: str = typer.Argument(..., help="Forgotten memory item id")):
    """Bring a forgotten item back so the assistant can use it again."""
    store = build_memory_store()
    try:
        restored = store.restore_memory(id)
    except ValueError as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(1) from exc
    if restored is None:
        console.print(f"[red]No forgotten item found: {id}[/red]")
        raise typer.Exit(1)
    console.print(f"[green]Restored[/green] {restored.id}: {restored.title}")
