#!/usr/bin/env python3
"""Exercise the Linux companion tmux through a linked terminal, without a real clipboard."""
import base64
import fcntl
import os
import pty
import select
import shlex
import struct
import subprocess
import sys
import tempfile
import termios
import time

binary = os.path.abspath(sys.argv[1])
with tempfile.TemporaryDirectory(prefix="svall-tmux-clipboard-") as home:
    socket = os.path.join(home, "tmux.sock")

    def tmux(*args):
        return subprocess.run([binary, "-S", socket, *args], check=True, capture_output=True).stdout.decode().strip()

    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))
    viewer = control = None
    try:
        tmux("new-session", "-d", "-s", "fleet", "-n", "keep")
        tmux("set", "-s", "set-clipboard", "on")
        tmux("set", "-s", "get-clipboard", "off")
        pane = tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "-t", "fleet:", "-n", "robot", "/bin/sh")
        tmux("new-session", "-d", "-s", "viewer", "cat -")
        tmux("link-window", "-k", "-s", pane, "-t", "viewer:0")
        control = subprocess.Popen([binary, "-S", socket, "-C", "attach", "-t", "fleet"], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        viewer = subprocess.Popen([binary, "-S", socket, "attach", "-t", "viewer"], stdin=slave, stdout=slave, stderr=slave, env={**os.environ, "TERM": "xterm-256color"})
        os.close(slave)

        count = 0
        def send(sequence):
            global count
            count += 1
            marker = f"MARKER{count}END"
            encoded = "".join(f"\\{b:03o}" for b in sequence)
            command = "printf %b " + shlex.quote(encoded) + "; printf " + shlex.quote(marker + "\\n")
            tmux("send-keys", "-t", pane, command, "Enter")
            # The command is echoed before execution; the marker appears again once it has run.
            data = b""
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                if select.select([master], [], [], 0.1)[0]:
                    data += os.read(master, 65536)
                    if data.count(marker.encode()) >= 2:
                        return data
            raise AssertionError(f"pane did not finish case {count}: {data!r}")

        send(b"")
        osc = lambda data: b"\x1b]52;c;" + data + b"\x07"
        wrapped = lambda payload: b"\x1bPtmux;" + payload.replace(b"\x1b", b"\x1b\x1b") + b"\x1b\\"
        text = base64.b64encode(b"svall-codex-copy")
        expected = osc(text)
        assert expected in send(osc(text)), "ordinary OSC 52 write did not reach viewer"
        assert expected in send(wrapped(osc(text))), "wrapped clipboard write did not reach viewer"
        assert tmux("show-buffer") == "svall-codex-copy"

        for option in ("off", "external"):
            tmux("set", "-s", "set-clipboard", option)
            assert expected not in send(wrapped(osc(text))), f"wrapped write ignored set-clipboard {option}"
        tmux("set", "-s", "set-clipboard", "on")
        tmux("set", "-s", "get-clipboard", "both")
        for sequence in (
            wrapped(osc(b"?")),
            b"\x1bP1tmux;" + osc(text).replace(b"\x1b", b"\x1b\x1b") + b"\x1b\\",
            wrapped(b"\x1b]52;c;" + text + b"\x07" + osc(text)),
            wrapped(b"\x1b]52;c;" + text + b"\x07\x1b[31m"),
            wrapped(b"\x1b]52;c;" + text + b"\x07junk"),
            wrapped(b"\x1b]52;p;" + text + b"\x07"),
            wrapped(b"\x1b]52;c;" + text + b"\x00\x07"),
            wrapped(b"\x1b]52;c;" + b"invalid=base64" + b"\x07"),
            wrapped(b"\x1b]0;not-clipboard\x07"),
        ):
            data = send(sequence)
            assert b"\x1b]52;" not in data, f"unexpected clipboard output: {sequence!r}"
            assert b"\x1b[31m" not in data, f"unexpected injected output: {sequence!r}"
            assert tmux("show-buffer") == "svall-codex-copy", f"unexpected clipboard change: {sequence!r}"
        print("linked viewer: direct and wrapped writes work; disabled writes, queries and injections are blocked")
    finally:
        for process in (viewer, control):
            if process:
                process.terminate()
                process.wait(timeout=5)
        subprocess.run([binary, "-S", socket, "kill-server"], capture_output=True)
        os.close(master)
