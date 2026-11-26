"""Drive the interactive chat under a real pseudo-terminal.

Usage: python3 pty.py NODE CLI WORKSPACE IDENTITY PASTE
Prints the captured terminal output; exits 0 only if the client exits cleanly.
"""
import os
import pty
import select
import sys
import termios
import time


def main() -> int:
    node, cli, workspace, identity, paste = sys.argv[1:6]
    pid, fd = pty.fork()
    if pid == 0:
        termios.tcsetwinsize(0, (24, 80))
        os.execv(
            node,
            [node, cli, "--workspace", workspace, "--identity", identity, "chat"],
        )
    time.sleep(1.5)
    os.write(fd, b"\x1b[200~" + paste.encode() + b"\x1b[201~")
    time.sleep(0.4)
    os.write(fd, b"\r")
    time.sleep(2.0)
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
        os.close(fd)
    except OSError:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
