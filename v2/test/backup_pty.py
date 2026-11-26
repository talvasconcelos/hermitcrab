"""Exercise encrypted backup prompts with a disposable passphrase."""

import errno
import os
import pty
import select
import sys
import time


def main() -> int:
    node, cli, workspace, action, path = sys.argv[1:]
    args = [node, cli, "--workspace", workspace, "--identity", "alpha", "backup", action, path]
    prompts = [b"Backup passphrase:"]
    if action == "create":
        args += ["--encrypt", "--json"]
        prompts.append(b"Confirm passphrase:")
    secret = b"fixture orchard compass lantern"
    pid, fd = pty.fork()
    if pid == 0:
        os.execv(node, args)
    output = bytearray()
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        if not select.select([fd], [], [], 0.2)[0]:
            continue
        try:
            chunk = os.read(fd, 65536)
        except OSError as error:
            if error.errno == errno.EIO:
                break
            raise
        if not chunk:
            break
        output.extend(chunk)
        if prompts and prompts[0] in output:
            prompts.pop(0)
            os.write(fd, secret + b"\r")
    else:
        os.kill(pid, 9)
    os.close(fd)
    _, status = os.waitpid(pid, 0)
    if secret in output:
        print("passphrase was echoed", file=sys.stderr)
        return 1
    sys.stdout.buffer.write(output)
    return int(bool(prompts) or os.waitstatus_to_exitcode(status) != 0)


if __name__ == "__main__":
    raise SystemExit(main())
