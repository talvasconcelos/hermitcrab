"""Drive the interactive chat under a real pseudo-terminal.

Usage: python3 pty.py NODE CLI WORKSPACE IDENTITY PASTE EXPECTED_OUTPUT_OR_CANCEL
       python3 pty.py --bare NODE CLI WORKSPACE IDENTITY - URL MESSAGE
       python3 pty.py --exec COMMAND [ARG...]
Prints the captured terminal output. `--bare` walks the first-run setup wizard
instead of `chat`; the PASTE slot always holds the message payload and is
ignored in bare mode, which supplies its own URL and first message. `--exec`
runs one command under a pseudo-terminal and returns its exit code.
"""
import os
import pty
import select
import signal
import sys
import termios
import time


def exec_under_pty(argv: list) -> int:
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(argv[0], argv)
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        readable, _, _ = select.select([fd], [], [], 0.2)
        if not readable:
            reaped, status = os.waitpid(pid, os.WNOHANG)
            if reaped:
                os.close(fd)
                return os.waitstatus_to_exitcode(status)
            continue
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            chunk = b''
        if not chunk:
            break
        sys.stdout.buffer.write(chunk)
    else:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        os.close(fd)
        return 124
    try:
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            reaped, status = os.waitpid(pid, os.WNOHANG)
            if reaped:
                return os.waitstatus_to_exitcode(status)
            time.sleep(0.05)
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        return 124
    finally:
        os.close(fd)


def main() -> int:
    if sys.argv[1:2] == ['--exec']:
        return exec_under_pty(sys.argv[2:])
    bare = '--bare' in sys.argv[1:]
    args = [value for value in sys.argv[1:] if value != '--bare']
    node, cli, workspace, identity, paste, *rest = args
    pid, fd = pty.fork()
    if pid == 0:
        termios.tcsetwinsize(0, (24, 80))
        os.execv(
            node,
            [node, cli, "--workspace", workspace, "--identity", identity]
            + ([] if bare else ["chat"]),
        )

    transcript = bytearray()

    def wait_for(marker: str, include_prior: bool = False) -> None:
        seen = transcript if include_prior else bytearray()
        deadline = time.monotonic() + 15
        while marker.encode() not in seen and time.monotonic() < deadline:
            if select.select([fd], [], [], 0.2)[0]:
                chunk = os.read(fd, 65536)
                seen.extend(chunk)
                if seen is not transcript:
                    transcript.extend(chunk)
                sys.stdout.buffer.write(chunk)
        if marker.encode() not in seen:
            raise RuntimeError(f"Missing terminal marker: {marker}")

    if bare:
        # A fresh home: answer setup, then the same command talks.
        url, message = rest[0], rest[1]
        os.write(fd, b"1\r")
        wait_for("Local server address")
        os.write(fd, url.encode() + b"\r")
        wait_for("Choose 1 or 2")
        os.write(fd, b"1\r")
        wait_for("Choose an installed local model")
        os.write(fd, b"1\r")
        wait_for("Time zone for reminders")
        os.write(fd, b"\r")
        wait_for("/help")
        os.write(fd, message.encode() + b"\r")
        wait_for("PTY_SETUP_REPLY")
        os.write(fd, b"/exit\r")
        wait_for("\x1b[?1049l")
        _, status = os.waitpid(pid, 0)
        return os.waitstatus_to_exitcode(status)

    if sys.argv[6:] == ['cancel']:
        wait_for('/help')
        os.write(fd, paste.encode() + b'\r')
        wait_for('Working')
        os.write(fd, b'queued terminal follow-up\r')
        wait_for('queued')
        os.write(fd, b'/help\r')
        wait_for('Commands:')
        if not sys.stdin.readline():
            raise RuntimeError('Provider did not reach the cancellation barrier')
        os.write(fd, b'\x1b')
        time.sleep(0.15)
        os.write(fd, b'\x1b\x03\x03')
        wait_for('Stopped')
        os.write(fd, b'\x03')
        time.sleep(0.5)
        os.write(fd, b'\x03')
        wait_for('\x1b[?1049l')
        _, status = os.waitpid(pid, 0)
        return os.waitstatus_to_exitcode(status)

    wait_for('/help')
    os.write(fd, b"\x1b[200~" + paste.encode() + b"\x1b[201~")
    time.sleep(0.4)
    os.write(fd, b"\r")
    wait_for(rest[0], include_prior=True)
    os.write(fd, b"/exit\r")
    time.sleep(0.5)
    while True:
        readable, _, _ = select.select([fd], [], [], 0.2)
        if not readable:
            break
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        sys.stdout.buffer.write(chunk)
    try:
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            reaped, status = os.waitpid(pid, os.WNOHANG)
            if reaped:
                return os.waitstatus_to_exitcode(status)
            time.sleep(0.05)
        print('Terminal child did not exit after /exit', file=sys.stderr)
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        return 124
    finally:
        os.close(fd)


if __name__ == "__main__":
    raise SystemExit(main())
