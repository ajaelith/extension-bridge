"""Exercise the built Native Messaging process using the browser wire format."""

import json
import os
import socket
import struct
import subprocess as sp
import tempfile
import unittest
from pathlib import Path
from time import monotonic

HOST = "target/release/bridge-native-host"
CLI = "target/release/bridge"
HELLO = {"type": "hello", "version": 1}


def frame(msg):
    body = json.dumps(msg).encode()
    return struct.pack("=I", len(body)) + body


def read(p):
    size = struct.unpack("=I", p.stdout.read(4))[0]
    return json.loads(p.stdout.read(size))


def post(p, msg):
    p.stdin.write(frame(msg))
    p.stdin.flush()


class Tests(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.base = Path(t.name)
        self.env = {
            **os.environ,
            "HOME": t.name,
            "XDG_CONFIG_HOME": t.name + "/config",
            "XDG_RUNTIME_DIR": t.name,
        }
        self.env.pop("BRIDGE_ADDR", None)
        self.env.pop("BRIDGE_TOKEN", None)

    def launch(self):
        p = sp.Popen([HOST], env=self.env, stdin=sp.PIPE, stdout=sp.PIPE)

        def cleanup():
            if p.poll() is None:
                p.kill()
            p.wait()
            p.stdin.close()
            p.stdout.close()

        self.addCleanup(cleanup)
        return p

    def ready(self):
        p = self.launch()
        for byte in frame(HELLO):
            p.stdin.write(bytes([byte]))
            p.stdin.flush()
        r = read(p)
        self.assertEqual(r["type"], "ready")
        s = self.base / "browser-bridge" / (r["label"] + ".sock")
        self.assertTrue(s.is_socket())
        self.assertEqual(s.stat().st_mode & 0o777, 0o600)
        self.assertEqual(s.parent.stat().st_mode & 0o777, 0o700)
        return p, s

    def stop(self, p, s):
        now = monotonic()
        post(p, {"type": "stop"})
        self.assertEqual(read(p), {"type": "stopped"})
        self.assertEqual(p.wait(2), 0)
        self.assertFalse(s.exists())
        return monotonic() - now

    def test_interrupted_startup(self):
        p = self.launch()
        p.stdin.write(frame(HELLO) + frame({"type": "stop"}))
        p.stdin.flush()
        self.assertEqual(read(p)["type"], "ready")
        self.assertEqual(read(p)["type"], "stopped")
        self.assertEqual(p.wait(2), 0)
        self.assertFalse(list(self.base.rglob("*.sock")))
        p = self.launch()
        p.stdin.write(frame(HELLO)[:3])
        p.stdin.close()
        p.wait(2)
        self.assertFalse(list(self.base.rglob("*.sock")))

    def configured(self, **settings):
        p = self.launch()
        post(p, dict(HELLO, **settings))
        msg = read(p)
        self.assertEqual(msg["type"], "ready")
        path = self.base / "browser-bridge" / (msg["label"] + ".sock")
        return p, path, msg["address"]

    def tcp(self, address):
        ip, port = address.rsplit(":", 1)
        s = socket.create_connection((ip.strip("[]"), int(port)), timeout=2)
        self.addCleanup(s.close)
        f = s.makefile("rb")
        self.addCleanup(f.close)
        hello = json.loads(f.readline())
        self.assertEqual(hello["method"], "bridge.hello")
        return s, f, hello["params"]

    def test_loopback_defaults(self):
        p, path, address = self.configured()
        self.assertFalse(path.with_suffix(".token").exists())
        self.assertTrue(address.startswith("127.0.0.1:"))
        s, f, hello = self.tcp(address)
        self.assertFalse(hello["tokenRequired"])
        s.sendall(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "method": "bridge.connect",
                    "params": {"challenge": hello["challenge"]},
                }
            ).encode()
            + b"\n"
        )
        self.assertEqual(json.loads(f.readline())["method"], "paired")
        request = read(p)
        self.assertEqual(request["type"], "pair")
        self.assertEqual(request["transport"], "TCP")
        s.sendall(b"{}\n")
        self.assertEqual(
            json.loads(f.readline())["error"]["message"], "INVALID_REQUEST"
        )
        s.shutdown(socket.SHUT_RDWR)
        self.assertEqual(read(p)["type"], "gone")
        self.assertEqual(f.readline(), b"")
        # A tokenless connection string also selects this instance.
        with sp.Popen(
            [CLI, "session", f"{address}/{path.stem}"], env=self.env,
            stdin=sp.PIPE, stdout=sp.PIPE,
        ) as c:
            self.assertEqual(read(p)["type"], "pair")
            self.assertEqual(json.loads(c.stdout.readline())["method"], "paired")
            c.stdin.close()
            self.assertEqual(c.wait(2), 0)
            self.assertEqual(read(p)["type"], "gone")
        self.stop(p, path)
        with self.assertRaises(OSError):
            self.tcp(address)

    def test_token_gate(self):
        import secrets

        token = secrets.token_hex(32)
        p, path, address = self.configured(token=token)
        token_path = path.with_suffix(".token")
        self.assertTrue(token_path.is_file())
        self.assertEqual(token_path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(token_path.read_text(), token)
        doctor = sp.check_output([CLI, "doctor"], env=self.env)
        self.assertNotIn(token.encode(), doctor)
        self.assertEqual(json.loads(doctor)["addresses"][path.stem], address)
        for transport in [{}, {"BRIDGE_ADDR": address}]:
            # An explicit wrong token overrides the private runtime token.
            cmd = sp.run(
                [CLI, "session"],
                env={**self.env, **transport, "BRIDGE_TOKEN": secrets.token_hex(32)},
                capture_output=True,
                timeout=2,
            )
            self.assertNotEqual(cmd.returncode, 0)
            self.assertFalse(cmd.stdout)
            self.assertNotIn(token.encode(), cmd.stderr)
            # Same-account clients discover the runtime token automatically.
            with sp.Popen(
                [CLI, "session"], env={**self.env, **transport},
                stdin=sp.PIPE, stdout=sp.PIPE,
            ) as c:
                request = read(p)
                self.assertEqual(request["type"], "pair")
                greeting = json.loads(c.stdout.readline())
                self.assertEqual(greeting["method"], "paired")
                self.assertEqual(greeting["params"]["phrase"], request["phrase"])
                c.stdin.close()
                self.assertEqual(c.wait(2), 0)
                self.assertEqual(read(p)["type"], "gone")
            with sp.Popen(
                [CLI, "session"],
                env={**self.env, **transport, "BRIDGE_TOKEN": token},
                stdin=sp.PIPE, stdout=sp.PIPE,
            ) as c:
                request = read(p)
                self.assertEqual(request["type"], "pair")
                greeting = json.loads(c.stdout.readline())
                self.assertEqual(greeting["method"], "paired")
                self.assertEqual(greeting["params"]["phrase"], request["phrase"])
                c.stdin.close()
                self.assertEqual(c.wait(2), 0)
                self.assertEqual(read(p)["type"], "gone")
        self.stop(p, path)
        self.assertFalse(token_path.exists())

    def test_settings(self):
        p, path, address = self.configured(address="unix")
        self.assertIsNone(address)
        self.stop(p, path)
        for invalid in [
            {"address": "0.0.0.0"},
            {"address": "::"},
            {"port": 65536},
            {"port": -1},
            {"token": ""},
        ]:
            proc = self.launch()
            post(proc, dict(HELLO, **invalid))
            self.assertEqual(read(proc)["reason"], "SETTINGS")
            self.assertEqual(proc.wait(2), 0)
        with socket.socket() as reserved:
            reserved.bind(("127.0.0.1", 0))
            port = reserved.getsockname()[1]
            proc = self.launch()
            post(proc, dict(HELLO, port=port))
            self.assertEqual(read(proc)["reason"], "BIND")
            self.assertEqual(proc.wait(2), 0)
        p, path, address = self.configured(port=port)
        self.assertEqual(address, "127.0.0.1:" + str(port))
        self.stop(p, path)
        p, path, address = self.configured(address="::1")
        self.assertTrue(address.startswith("[::1]:"))
        self.tcp(address)
        self.stop(p, path)

    def test_incomplete_connections(self):
        p, path, address = self.configured()
        for _ in range(6):
            self.tcp(address)
        self.assertLess(self.stop(p, path), 2)

    def test_cycles(self):
        times = [self.stop(*self.ready()) for _ in range(100)]
        print("100 host cycles, maximum stop latency %.1f ms" % (max(times) * 1000))
        self.assertLess(max(times), 2)

    def test_pending_disconnect(self):
        p, path = self.ready()
        s, f = self.client(path)
        self.assertEqual(json.loads(f.readline())["method"], "paired")
        pair = read(p)
        request = {
            "jsonrpc": "2.0",
            "method": "page.wait",
            "params": {"text": "Books"},
            "id": "1",
        }
        s.sendall(json.dumps(request).encode() + b"\n")
        self.assertEqual(read(p)["type"], "request")
        s.shutdown(socket.SHUT_RDWR)
        self.assertEqual(read(p)["type"], "gone")
        s, f = self.client(path)
        f.readline()
        self.assertNotEqual(read(p)["key"], pair["key"])
        post(
            p,
            {
                "type": "reply",
                "key": pair["key"],
                "body": {"id": "1", "result": "stale"},
            },
        )
        self.stop(p, path)
        self.assertEqual(f.read(), b"")

    def test_recovery(self):
        a, s = self.ready()
        b, t = self.ready()
        self.assertNotEqual(s, t)
        self.assertEqual(
            len(
                json.loads(sp.check_output([CLI, "doctor"], env=self.env))["instances"]
            ),
            2,
        )
        self.assertNotEqual(
            sp.run([CLI, "session"], env=self.env, stderr=sp.PIPE).returncode, 0
        )
        a.kill()
        a.wait(2)
        self.assertTrue(s.exists())
        c, u = self.ready()
        self.assertFalse(s.exists())
        self.assertTrue(t.exists())
        self.stop(c, u)
        b.stdin.close()
        b.wait(2)
        self.assertFalse(t.exists())

    def test_registration(self):
        for verb in ["install", "check", "install", "remove", "remove"]:
            sp.run(
                ["node", "scripts/register.mjs", verb, "chrome", "chromium", "firefox"],
                env=self.env,
                stdout=sp.PIPE,
                check=True,
            )
        self.assertEqual(list(self.base.rglob("*.json")), [])

    def test_handshake(self):
        for msg in [struct.pack("=I", 262145), b"\0" * 4, struct.pack("=I", 1) + b"!"]:
            p = self.launch()
            p.stdin.write(msg)
            p.stdin.flush()
            self.assertNotEqual(p.wait(2), 0)
        p = self.launch()
        post(p, dict(HELLO, version=0))
        self.assertEqual(read(p)["reason"], "VERSION")
        p.wait(2)
        self.base.chmod(0o755)
        p = self.launch()
        post(p, HELLO)
        self.assertEqual(read(p)["reason"], "RUNTIME")
        p.wait(2)
        self.assertFalse(list(self.base.rglob("*.sock")))

    def client(self, path):
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(1)
        self.addCleanup(s.close)
        s.connect(str(path))
        f = s.makefile("rb")
        self.addCleanup(f.close)
        return s, f

    def test_pairing(self):
        p, path = self.ready()
        s, f = self.client(path)
        self.assertEqual(json.loads(f.readline())["method"], "paired")
        a = read(p)
        self.assertEqual(a["type"], "pair")
        _, busy = self.client(path)
        self.assertEqual(json.loads(busy.readline())["error"]["message"], "BUSY")
        s.shutdown(socket.SHUT_RDWR)
        self.assertEqual(read(p)["type"], "gone")
        s, f = self.client(path)
        self.assertEqual(json.loads(f.readline())["method"], "paired")
        key = read(p)["key"]
        self.assertNotEqual(key, a["key"])
        q = {"jsonrpc": "2.0", "id": "1", "method": "browser.status", "params": {}}
        for bad in [
            b"bad",
            json.dumps(dict(q, method="unknown")).encode(),
            json.dumps(dict(q, params={"x": True})).encode(),
        ]:
            s.sendall(bad + b"\n")
            self.assertEqual(
                json.loads(f.readline())["error"]["message"], "INVALID_REQUEST"
            )
        s.sendall(json.dumps(q).encode() + b"\n")
        self.assertEqual(read(p)["body"], q)
        post(
            p, {"type": "chunk", "id": "1", "seq": 0, "key": key, "data": "x" * 131072}
        )
        self.assertEqual(len(json.loads(f.readline())["params"]["data"]), 131072)
        self.assertEqual(read(p)["seq"], 0)
        self.stop(p, path)
        self.assertEqual(f.readline(), b"")

    def test_pipelined_requests(self):
        p, path = self.ready()
        s, f = self.client(path)
        self.assertEqual(json.loads(f.readline())["method"], "paired")
        key = read(p)["key"]
        q1 = {"jsonrpc": "2.0", "id": "p1", "method": "browser.status", "params": {}}
        q2 = {
            "jsonrpc": "2.0",
            "id": "p2",
            "method": "page.wait",
            "params": {"text": "Books"},
        }
        s.sendall(json.dumps(q1).encode() + b"\n")
        s.sendall(json.dumps(q2).encode() + b"\n")
        forwarded = [read(p), read(p)]
        self.assertEqual([e["body"]["id"] for e in forwarded], ["p1", "p2"])
        # A duplicate id is rejected while the first copy is still outstanding.
        s.sendall(json.dumps(q1).encode() + b"\n")
        busy = json.loads(f.readline())
        self.assertEqual((busy["id"], busy["error"]["message"]), ("p1", "BUSY"))
        post(
            p,
            {
                "type": "reply",
                "key": key,
                "body": {"jsonrpc": "2.0", "id": "p2", "result": {"found": True}},
            },
        )
        post(
            p,
            {
                "type": "reply",
                "key": key,
                "body": {"jsonrpc": "2.0", "id": "p1", "result": {"shared": True}},
            },
        )
        replies = {json.loads(f.readline())["id"]: True, json.loads(f.readline())["id"]: True}
        self.assertEqual(set(replies), {"p1", "p2"})
        self.stop(p, path)
        self.assertEqual(f.readline(), b"")

    def test_stalled_transfer(self):
        p, path = self.ready()
        s, f = self.client(path)
        self.assertEqual(json.loads(f.readline())["method"], "paired")
        key = read(p)["key"]
        q = {
            "jsonrpc": "2.0",
            "id": "unicode",
            "method": "page.wait",
            "params": {"text": "界" * 682},
        }
        s.sendall(json.dumps(q, ensure_ascii=False).encode() + b"\n")
        self.assertEqual(read(p)["body"], q)
        data = "x" * 131072
        post(p, {"type": "chunk", "id": "unicode", "seq": 0, "key": key, "data": data})
        self.assertEqual(read(p)["seq"], 0)
        # Do not read the socket. The host must keep shutdown bounded.
        post(p, {"type": "chunk", "id": "unicode", "seq": 1, "key": key, "data": data})
        post(p, {"type": "stop"})
        while read(p)["type"] != "stopped":
            pass
        self.assertEqual(p.wait(2), 0)
        self.assertFalse(path.exists())

    def test_native_boundary(self):
        p, path = self.ready()
        for size in (262144, 262145):
            start = '{"message":"界'.encode()
            end = b'"}'
            payload = start + b"a" * (size - len(start) - len(end)) + end
            p.stdin.write(
                struct.pack("=I", size) + (payload if size == 262144 else b"")
            )
            p.stdin.flush()
            if size == 262144:
                s, f = self.client(path)
                self.assertEqual(json.loads(f.readline())["method"], "paired")
                self.assertEqual(read(p)["type"], "pair")
        p.wait(2)
        self.assertFalse(path.exists())


if __name__ == "__main__":
    unittest.main()
