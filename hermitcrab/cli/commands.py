"""CLI commands for hermitcrab."""

import asyncio
import logging
import os
import signal
import sys
from typing import Any

import typer
from rich.console import Console

from hermitcrab import __logo__, __version__
from hermitcrab.cli.agent_loop_factory import build_agent_loop_kwargs as _build_agent_loop_kwargs
from hermitcrab.cli.channel_commands import channels_app
from hermitcrab.cli.config_helpers import (
    load_runtime_config as _load_runtime_config,
)
from hermitcrab.cli.cron_commands import cron_app
from hermitcrab.cli.cron_helpers import build_cron_service as _build_cron_service
from hermitcrab.cli.diagnostic_commands import register_diagnostic_commands
from hermitcrab.cli.gateway_commands import register_gateway_commands
from hermitcrab.cli.interactive import (
    consume_outbound_loop as _consume_outbound_loop,
)
from hermitcrab.cli.interactive import (
    print_agent_response as _print_agent_response,
)
from hermitcrab.cli.interactive import (
    restore_terminal as _restore_terminal,
)
from hermitcrab.cli.interactive import (
    run_interactive_mode,
)
from hermitcrab.cli.journal_commands import journal_app
from hermitcrab.cli.memory_commands import memory_app
from hermitcrab.cli.model_commands import model_app
from hermitcrab.cli.onboarding_commands import onboarding_app
from hermitcrab.cli.people_commands import people_app
from hermitcrab.cli.provider_factory import make_provider
from hermitcrab.cli.provider_login import provider_app
from hermitcrab.cli.reminder_commands import reminders_app
from hermitcrab.cli.session_commands import session_app
from hermitcrab.cli.setup_commands import register_setup_commands
from hermitcrab.cli.user_commands import user_app

app = typer.Typer(
    name="hermitcrab",
    help=f"{__logo__} hermitcrab - Personal AI Assistant",
    no_args_is_help=True,
)

console = Console()
register_setup_commands(app)
register_gateway_commands(app)


def version_callback(value: bool):
    if value:
        console.print(f"{__logo__} hermitcrab v{__version__}")
        raise typer.Exit()


@app.callback()
def main(
    version: bool = typer.Option(None, "--version", "-v", callback=version_callback, is_eager=True),
):
    """hermitcrab - Personal AI Assistant."""
    pass


# ============================================================================
# Nostr Listen Mode
# ============================================================================


def _run_nostr_mode(
    agent_loop: Any,
    bus: Any,
    nostr_pubkey: str,
    markdown: bool,
    thinking_ctx: Any,
    timeout_monitor: Any,
) -> None:
    """
    Run agent in Nostr listen mode.

    Listens for encrypted DMs from the specified pubkey and responds via Nostr.

    Args:
        agent_loop: AgentLoop instance for processing messages.
        bus: MessageBus for communication.
        nostr_pubkey: Nostr pubkey (npub or hex) to listen for.
        markdown: Whether to render responses as Markdown.
        thinking_ctx: Context manager for "thinking" spinner.
        timeout_monitor: Session timeout monitor service.
    """

    # Normalize pubkey to hex
    try:
        if nostr_pubkey.startswith("npub"):
            from pynostr.key import PublicKey

            hex_pubkey = PublicKey.from_npub(nostr_pubkey).hex()
        else:
            hex_pubkey = nostr_pubkey
    except Exception as e:
        console.print(f"[red]Invalid Nostr pubkey format: {e}[/red]")
        console.print("Use npub... or hex format")
        raise typer.Exit(1)

    session_key = f"nostr:{hex_pubkey}"

    console.print(f"{__logo__} Nostr listen mode")
    console.print(f"Listening for DMs from: [cyan]{nostr_pubkey[:10]}...[/cyan]")
    console.print(f"Session key: [dim]{session_key}[/dim]")
    console.print("Press Ctrl+C to quit\n")

    def _exit_on_sigint(signum, frame):
        _restore_terminal()
        console.print("\nGoodbye!")
        os._exit(0)

    signal.signal(signal.SIGINT, _exit_on_sigint)

    async def run_nostr_listen():
        await timeout_monitor.start()
        bus_task = asyncio.create_task(agent_loop.run())
        turn_done = asyncio.Event()
        turn_done.set()
        turn_response: list[tuple[str, str | None]] = []

        outbound_task = asyncio.create_task(
            _consume_outbound_loop(
                bus,
                agent_loop,
                turn_done,
                turn_response,
                render_markdown=markdown,
                console=console,
            )
        )

        try:
            while True:
                try:
                    # Wait for inbound message via bus
                    msg = await asyncio.wait_for(bus.consume_inbound(), timeout=1.0)

                    if msg.session_key != session_key:
                        continue

                    turn_done.clear()
                    turn_response.clear()

                    console.print(
                        f"\n[cyan]Received message from Nostr:[/cyan] {msg.content[:50]}..."
                    )

                    with thinking_ctx():
                        await turn_done.wait()

                    if turn_response:
                        content, model_label = turn_response[0]
                        _print_agent_response(
                            content,
                            render_markdown=markdown,
                            console=console,
                            model_label=model_label,
                        )

                except asyncio.TimeoutError:
                    continue
                except asyncio.CancelledError:
                    break
        finally:
            timeout_monitor.stop()
            agent_loop.stop()
            outbound_task.cancel()
            await asyncio.gather(bus_task, outbound_task, return_exceptions=True)
            await agent_loop.close()

    asyncio.run(run_nostr_listen())


# ============================================================================
# Agent Commands
# ============================================================================


class _InterceptStdlibLogging(logging.Handler):
    """Route stdlib logging (LiteLLM, httpx, ...) through loguru so it reaches our sinks.

    LiteLLM's provider warnings go through ``logging``, not loguru — without this bridge they
    print to the console and never reach the log file, which is exactly where a failed call
    needs to leave evidence.
    """

    def emit(self, record: logging.LogRecord) -> None:
        from loguru import logger

        try:
            level = logger.level(record.levelname).name
        except ValueError:
            level = record.levelno
        # ponytail: loguru's documented depth for a stdlib bridge; only affects the file:line shown.
        logger.opt(depth=6, exception=record.exc_info).log(level, record.getMessage())


def _configure_runtime_logging(config, logs: bool) -> None:
    """Send warnings/errors to a file, and the console only when --logs is passed.

    The console used to be silenced with ``logger.disable("hermitcrab")``, which discards
    records before any handler — so a failed run left nothing on disk to inspect either.
    """
    from loguru import logger

    logger.remove()
    logger.add(sys.stderr, level="DEBUG" if logs else "CRITICAL")
    log_path = config.system_root_path / "logs" / "hermitcrab.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    logger.add(log_path, level="WARNING", rotation="5 MB", retention=3)
    logging.basicConfig(handlers=[_InterceptStdlibLogging()], level=logging.INFO, force=True)
    # LiteLLM attaches its own stderr handler, so its warnings ignored --logs; let the bridge
    # above route them to our sinks instead.
    for name in ("LiteLLM", "litellm"):
        logging.getLogger(name).handlers = []


@app.command()
def agent(
    message: str = typer.Option(None, "--message", "-m", help="Message to send to the agent"),
    session_id: str = typer.Option("cli:direct", "--session", "-s", help="Session ID"),
    markdown: bool = typer.Option(
        True, "--markdown/--no-markdown", help="Render assistant output as Markdown"
    ),
    logs: bool = typer.Option(
        False, "--logs/--no-logs", help="Show hermitcrab runtime logs during chat"
    ),
    nostr_pubkey: str | None = typer.Option(
        None,
        "--nostr-pubkey",
        help="Nostr pubkey (npub or hex) to listen for DMs. If provided, starts Nostr listen loop instead of console input.",
    ),
):
    """
    Interact with the agent directly.

    Use --nostr-pubkey to listen for Nostr DMs, or run without flags for interactive CLI mode.
    """
    from hermitcrab.agent.loop import AgentLoop
    from hermitcrab.bus.queue import MessageBus
    from hermitcrab.session.timeout_service import SessionTimeoutService

    config = _load_runtime_config()

    bus = MessageBus()
    provider = make_provider(config, console)

    # Create cron service for tool usage (no callback needed for CLI unless running)
    cron = _build_cron_service()

    _configure_runtime_logging(config, logs)

    agent_loop = AgentLoop(
        bus=bus,
        **_build_agent_loop_kwargs(config, provider, cron_service=cron),
    )
    timeout_monitor = SessionTimeoutService(
        agent_loop.process_expired_sessions,
        interval_s=min(60, max(5, config.agents.defaults.inactivity_timeout_s // 6)),
        enabled=bool(nostr_pubkey or not message),
    )

    # Show spinner when logs are off (no output to miss); skip when logs are on
    def _thinking_ctx():
        if logs:
            from contextlib import nullcontext

            return nullcontext()
        # Animated spinner is safe to use with prompt_toolkit input handling
        return console.status("[dim]hermitcrab is thinking...[/dim]", spinner="dots")

    async def _cli_progress(content: str, *, tool_hint: bool = False) -> None:
        if not content or not content.strip():
            return
        ch = agent_loop.channels_config
        if ch and tool_hint and not ch.send_tool_hints:
            return
        if ch and not tool_hint and not ch.send_progress:
            return
        console.print(f"  [dim]↳ {content}[/dim]")

    if message:
        # Single message mode — direct call, no bus needed
        async def run_once():
            with _thinking_ctx():
                response = await agent_loop.process_direct(
                    message, session_id, on_progress=_cli_progress
                )
            _print_agent_response(response, render_markdown=markdown, console=console)
            await agent_loop.close()

        asyncio.run(run_once())
    elif nostr_pubkey:
        # Nostr DM listen mode
        _run_nostr_mode(
            agent_loop=agent_loop,
            bus=bus,
            nostr_pubkey=nostr_pubkey,
            markdown=markdown,
            thinking_ctx=_thinking_ctx,
            timeout_monitor=timeout_monitor,
        )
    else:
        # Interactive mode — route through bus like other channels
        run_interactive_mode(
            bus=bus,
            agent_loop=agent_loop,
            timeout_monitor=timeout_monitor,
            session_id=session_id,
            markdown=markdown,
            thinking_ctx=_thinking_ctx,
            console=console,
        )


app.add_typer(channels_app, name="channels")


app.add_typer(cron_app, name="cron")

app.add_typer(reminders_app, name="reminders")

app.add_typer(people_app, name="people")

app.add_typer(user_app, name="user")

app.add_typer(onboarding_app, name="onboarding")

app.add_typer(session_app, name="session")

app.add_typer(model_app, name="model")


register_diagnostic_commands(app)
app.add_typer(journal_app, name="journal")
app.add_typer(memory_app, name="memory")
app.add_typer(provider_app, name="provider")


if __name__ == "__main__":
    app()
