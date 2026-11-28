#!/usr/bin/env python3
"""Run the opencode TUI headless and check what it drew.

Usage: tui-screen.py [--opencode COMMAND] [--session ID] SECONDS STRING...

Opens a session in a 200x50 pseudo-terminal, waits SECONDS, rebuilds the final screen from the escape sequences, prints
the rows from the topmost STRING found to a few below the lowest one and exits 0 only if every STRING is in the session
sidebar. Only the sidebar is searched, so text of the session messages cannot match. The opencode process group is
ended afterwards, also when this script is interrupted or gets SIGTERM.
  --session ID        the session to open. Default: among the 1000 latest top-level sessions of the current project,
                      as `opencode session list` has them, the latest that has been idle for more than a day (so no
                      live session is touched).
  --opencode COMMAND  what to run instead of `opencode`, split like a shell line: a wrapper for another server.
The environment passes through, except the variables that mark the shell of an opencode session.
"""
import argparse, fcntl, json, os, pty, re, select, shlex, shutil, signal, struct, subprocess, sys, termios, time, unicodedata

ROWS, COLS = 50, 200
SIDEBAR = COLS - 42  # the session sidebar is the rightmost 42 columns
CSI = re.compile(r'\x1b\[([0-?]*)[ -/]*([@-~])')
SKIP = re.compile(r'\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P_^].*?\x1b\\|\x1b[ -/]*[0-~]', re.S)
DA_QUERY, DA_ANSWER = b'\x1b[c', b'\x1b[?62;22c'  # the primary device attributes query and its answer
LISTED = 1000  # `session list` gives the 100 latest sessions unless asked for more
SESSION_ENV = ('AGENT', 'OPENCODE', 'OPENCODE_PID', 'OPENCODE_SESSION_ID', 'OPENCODE_TERMINAL')  # set in a session's shell


def tui_env():
    env = {k: v for k, v in os.environ.items() if k not in SESSION_ENV}
    env.update(TERM='xterm-256color', COLORTERM='truecolor')
    return env


def idle_session(command):
    listed = subprocess.run([*command, 'session', 'list', '--max-count', str(LISTED), '--format', 'json'], env=tui_env(),
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    if listed.returncode != 0:
        sys.exit(f'`session list` failed: {listed.stderr.strip()[:200]}')
    before = (time.time() - 86400) * 1000
    idle = [s for s in json.loads(listed.stdout) if s['updated'] < before]
    if not idle:
        sys.exit(f'none of the {LISTED} latest sessions of this project has been idle for more than a day: name one with --session')
    return max(idle, key=lambda s: s['updated'])['id']


def capture(command, seconds):
    pid, fd = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', ROWS, COLS, 0, 0))
        try:
            os.execvpe(command[0], command, tui_env())
        finally:
            os._exit(127)
    raw = bytearray()
    answered = 0  # the query is looked for from here on, so one split between two chunks is still found
    deadline = time.monotonic() + seconds
    try:
        while time.monotonic() < deadline:
            if not select.select([fd], [], [], 0.2)[0]:
                continue
            try:
                chunk = os.read(fd, 65536)
                if not chunk:
                    break
                raw += chunk
                while (at := raw.find(DA_QUERY, answered)) >= 0:
                    os.write(fd, DA_ANSWER)
                    answered = at + len(DA_QUERY)
            except OSError:  # the command has ended
                break
            answered = max(answered, len(raw) - len(DA_QUERY) + 1)
    finally:
        end_group(pid)
        os.close(fd)
    return raw


def end_group(pid):
    """End the process group of the command: SIGTERM, and three seconds later SIGKILL for what is left of it."""
    def signalled(sig):
        try:
            os.killpg(pid, sig)
            return True
        except (ProcessLookupError, PermissionError):  # nothing is left to signal (macOS: EPERM when only a zombie is)
            return False

    reaped = False
    for sig in (signal.SIGTERM, signal.SIGKILL):
        signalled(sig)
        for _ in range(30):
            reaped = reaped or os.waitpid(pid, os.WNOHANG)[0] != 0
            if reaped and not signalled(0):
                return
            time.sleep(0.1)


def on_sigterm(signum, frame):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)  # a second one is not to cut the cleanup short
    sys.exit(128 + signum)


def render(text):
    grid = [[' '] * COLS for _ in range(ROWS)]
    r = c = i = 0
    while i < len(text):
        ch = text[i]
        if ch == '\x1b':
            m = CSI.match(text, i)
            if not m:
                s = SKIP.match(text, i)
                i = s.end() if s else i + 1
                continue
            params, final = m.groups()
            nums = [int(p) if p.isdigit() else 0 for p in params.lstrip('?<>=').split(';')]
            n = nums[0] or 1
            if final in 'Hf':
                r, c = n - 1, (nums[1] if len(nums) > 1 and nums[1] else 1) - 1
            elif final == 'A':
                r -= n
            elif final == 'B':
                r += n
            elif final == 'C':
                c += n
            elif final == 'D':
                c -= n
            elif final == 'G':
                c = n - 1
            elif final == 'd':
                r = n - 1
            elif final == 'J' and nums[0] in (2, 3) or final == 'h' and params == '?1049':
                grid = [[' '] * COLS for _ in range(ROWS)]
            elif final == 'J' and nums[0] == 0 and 0 <= r < ROWS:
                grid[r][max(c, 0):] = [' '] * (COLS - max(c, 0))
                for row in grid[r + 1:]:
                    row[:] = [' '] * COLS
            elif final == 'K' and 0 <= r < ROWS:
                lo, hi = {0: (c, COLS), 1: (0, c + 1), 2: (0, COLS)}.get(nums[0], (0, 0))
                grid[r][max(lo, 0):hi] = [' '] * (hi - max(lo, 0))
            elif final == 'X' and 0 <= r < ROWS:
                grid[r][max(c, 0):c + n] = [' '] * len(grid[r][max(c, 0):c + n])
            r, c = min(max(r, 0), ROWS - 1), max(c, 0)
            i = m.end()
            continue
        if ch == '\r':
            c = 0
        elif ch == '\n':
            r = min(r + 1, ROWS - 1)
        elif ch == '\b':
            c = max(c - 1, 0)
        elif ch >= ' ' and ch != '\x7f' and not unicodedata.combining(ch):
            wide = unicodedata.east_asian_width(ch) in ('W', 'F')
            if c < COLS:
                grid[r][c] = ch
            if wide and c + 1 < COLS:
                grid[r][c + 1] = ''  # the right half of a wide character
            c += 2 if wide else 1
        i += 1
    return grid


def find(grid, needle):
    for r, row in enumerate(grid):
        cells = row[SIDEBAR:]
        at = ''.join(cells).find(needle)
        if at < 0:
            continue
        seen = 0
        for col, cell in enumerate(cells):
            if seen == at and cell:
                return r, SIDEBAR + col
            seen += len(cell)
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--opencode', metavar='COMMAND')
    parser.add_argument('--session', metavar='ID')
    parser.add_argument('seconds', type=float)
    parser.add_argument('needles', nargs='+', metavar='STRING')
    args = parser.parse_args()
    command = shlex.split(args.opencode) if args.opencode else [shutil.which('opencode') or sys.exit('opencode is not on PATH')]
    signal.signal(signal.SIGTERM, on_sigterm)  # so that `finally` in capture() runs
    session = args.session or idle_session(command)
    print(f'session {session}')
    grid = render(capture([*command, '-s', session], args.seconds).decode('utf-8', 'replace'))
    spots = {n: find(grid, n) for n in args.needles}
    found = [spot for spot in spots.values() if spot]
    if found:
        (top, col), (bottom, _) = min(found), max(found)
        for row in grid[top:bottom + 7]:
            print('  | ' + ''.join(row[col:]).rstrip())
    missing = [n for n, spot in spots.items() if not spot]
    print(f'missing in the sidebar: {missing}' if missing else 'all strings drawn')
    return 1 if missing else 0


if __name__ == '__main__':
    sys.exit(main())
