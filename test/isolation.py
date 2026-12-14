"""Check the release socket permissions with disposable identities, never host root."""

import os
import socket
import subprocess
import sys
from pathlib import Path

from host import Tests, read

if __name__ == "__main__":
    if os.geteuid() != 0:
        subprocess.run(
            [
                "unshare",
                "--user",
                "--map-root-user",
                "--map-auto",
                sys.executable,
                __file__,
            ],
            check=True,
        )
        sys.exit(0)
    mappings = Path("/proc/self/uid_map").read_text().splitlines()
    if len(mappings) < 2 or mappings[0].split()[1] == "0":
        sys.exit("Use an unprivileged account with subordinate UIDs.")
    test = Tests()
    test.setUp()
    try:
        host, path = test.ready()
        # The parent identity can reach the listener and gets only a pairing request.
        with socket.socket(socket.AF_UNIX) as c:
            c.connect(str(path))
            assert read(host)["type"] == "pair"
        assert read(host)["type"] == "gone"
        pid = os.fork()
        if pid == 0:
            os.setgid(1)
            os.setuid(1)
            with socket.socket(socket.AF_UNIX) as c:
                try:
                    c.connect(str(path))
                except PermissionError:
                    os._exit(0)
            os._exit(1)
        _, status = os.waitpid(pid, 0)
        if status:
            raise AssertionError("Secondary identity failed the isolation check")
        test.stop(host, path)
        print("PASS separate mapped UID denied on live socket")
    finally:
        test.doCleanups()
