"""Run commands in a PTY and report the visible screen, including erased rows."""
import codecs
import errno
import json
import os
import pty
import re
import select
import sys
import termios
import time
import unicodedata


class Screen:
    def __init__(self, rows=44, cols=140):
        self.rows, self.cols = rows, cols
        self.lines = [[' '] * cols for _ in range(rows)]
        self.row = self.col = 0
        self.pending = ''

    def feed(self, text):
        text = self.pending + text
        self.pending = ''
        at = 0
        while at < len(text):
            char = text[at]
            if char == '\x1b':
                if at + 1 >= len(text):
                    self.pending = text[at:]
                    break
                if text[at + 1] == '[':
                    match = re.match(r'\x1b\[([0-9;:?<=>]*)([ -/]*)([@-~])', text[at:])
                    if not match:
                        self.pending = text[at:]
                        break
                    raw, _, command = match.groups()
                    nums = [int(n or 0) for n in re.split(r'[;:]', raw.lstrip('?<=>'))]
                    n = nums[0] or 1
                    if command in 'Hf':
                        self.row = min(self.rows - 1, (nums[0] or 1) - 1)
                        self.col = min(self.cols - 1, ((nums[1] if len(nums) > 1 else 1) or 1) - 1)
                    elif command == 'A': self.row = max(0, self.row - n)
                    elif command == 'B': self.row = min(self.rows - 1, self.row + n)
                    elif command == 'C': self.col = min(self.cols - 1, self.col + n)
                    elif command == 'D': self.col = max(0, self.col - n)
                    elif command == 'G': self.col = min(self.cols - 1, n - 1)
                    elif command == 'J':
                        if nums[0] in (2, 3): self.lines = [[' '] * self.cols for _ in range(self.rows)]
                        elif nums[0] == 0:
                            self.lines[self.row][self.col:] = [' '] * (self.cols - self.col)
                            for row in range(self.row + 1, self.rows): self.lines[row] = [' '] * self.cols
                    elif command == 'K':
                        start, end = (0, self.cols) if nums[0] == 2 else ((0, self.col + 1) if nums[0] == 1 else (self.col, self.cols))
                        self.lines[self.row][start:end] = [' '] * (end - start)
                    at += match.end()
                    continue
                if text[at + 1] in ']_P':
                    end = re.search(r'\x07|\x1b\\', text[at + 2:])
                    if not end:
                        self.pending = text[at:]
                        break
                    at += 2 + end.end()
                    continue
                at += 2
                continue
            if char == '\r': self.col = 0
            elif char == '\n':
                self.row += 1
                if self.row >= self.rows:
                    self.lines.pop(0)
                    self.lines.append([' '] * self.cols)
                    self.row = self.rows - 1
            elif char == '\b': self.col = max(0, self.col - 1)
            elif char >= ' ' and not unicodedata.combining(char):
                if self.col >= self.cols:
                    self.col = 0
                    self.row = min(self.rows - 1, self.row + 1)
                self.lines[self.row][self.col] = char
                self.col += 2 if unicodedata.east_asian_width(char) in 'WF' else 1
            at += 1

    def text(self):
        return '\n'.join(''.join(row).rstrip() for row in self.lines)


def main():
    plan = json.load(sys.stdin)
    pid, fd = pty.fork()
    if pid == 0:
        termios.tcsetwinsize(0, (44, 140))
        os.execv(plan['node'], [plan['node'], plan['cli'], '--workspace', plan['root'], '--identity', 'alpha', 'chat', plan['ref']])
    screen = Screen()
    decoder = codecs.getincrementaldecoder('utf-8')('replace')
    output = []
    reaped = False

    def wait_for(marker):
        deadline = time.monotonic() + 12
        seen = ''
        while time.monotonic() < deadline:
            if select.select([fd], [], [], .1)[0]:
                try:
                    chunk = os.read(fd, 65536)
                except OSError as error:
                    # Linux reports EIO, not EOF, once the child closes its side.
                    if error.errno == errno.EIO:
                        break
                    raise
                decoded = decoder.decode(chunk)
                seen += decoded
                screen.feed(decoded)
                if marker in re.sub(r'\x1b\[[0-9;?]*[ -/]*[@-~]', '', seen) and marker in screen.text():
                    # Drain the rest of the completed render before taking a frame.
                    while select.select([fd], [], [], .1)[0]:
                        try:
                            drained = os.read(fd, 65536)
                        except OSError as error:
                            if error.errno == errno.EIO:
                                break
                            raise
                        screen.feed(decoder.decode(drained))
                    return
        raise RuntimeError(f'Missing screen marker {marker!r}: {screen.text()} raw={seen[-1000:]!r}')

    try:
        wait_for('/help')
        output.append(screen.text())
        for step in plan['steps']:
            os.write(fd, step['command'].encode() + b'\r')
            wait_for(step['expect'])
            output.append(screen.text())
        os.write(fd, b'/exit\r')
        status = None
        while True:
            if select.select([fd], [], [], .1)[0]:
                try:
                    chunk = os.read(fd, 65536)
                    if not chunk: break
                    screen.feed(decoder.decode(chunk))
                except OSError as error:
                    if error.errno == errno.EIO: break
                    raise
            done, value = os.waitpid(pid, os.WNOHANG)
            if done:
                status = value
                reaped = True
                break
        if not reaped:
            _, status = os.waitpid(pid, 0)
            reaped = True
        if os.waitstatus_to_exitcode(status): raise RuntimeError('terminal child failed')
        print(json.dumps(output))
    finally:
        if not reaped:
            try: os.kill(pid, 15)
            except ProcessLookupError: pass
            os.waitpid(pid, 0)
        os.close(fd)


if __name__ == '__main__':
    main()
