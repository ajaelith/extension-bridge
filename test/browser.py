"""End-to-end Linux test. Run only on a private Xvfb display with disposable profiles."""

import http.server
import io
import json
import os
import select
import shutil
import signal
import subprocess as sp
import sys
import tempfile
import threading
import time
import urllib.parse
from pathlib import Path

from PIL import Image, ImageGrab
from Xlib import XK, X, display
from Xlib.ext import xtest

root = Path(__file__).resolve().parents[1]
os.chdir(root)
profile = tempfile.TemporaryDirectory()
tmp = Path(profile.name)
print("test directory", tmp, flush=True)
browser = sys.argv[1] if len(sys.argv) > 1 else "chrome-test"
if browser not in ["chrome", "chromium", "chrome-test", "firefox"] or sys.argv[
    2:
] not in (
    [],
    ["pi"],
    ["edge"],
    ["lifecycle"],
    ["profiles"],
    ["benchmark"],
    ["settings"],
    ["sessions"],
    ["pipeline"],
):
    raise SystemExit(
        "Use browser.py [chrome|chromium|chrome-test|firefox] [pi|edge|lifecycle|profiles|benchmark|settings|sessions|pipeline]"
    )
if not __debug__:
    raise SystemExit("Run verification with assertions enabled")
artifacts = Path(os.environ.get("BRIDGE_EVIDENCE", tmp / "evidence")) / browser
artifacts.mkdir(exist_ok=True, parents=True)
env = {
    **os.environ,
    "HOME": str(tmp),
    "XDG_CONFIG_HOME": str(tmp / ".config"),
    "XDG_RUNTIME_DIR": str(tmp / "run"),
    "MOZ_ENABLE_WAYLAND": "0",
    "GDK_BACKEND": "x11",
}
env.pop("BRIDGE_TOKEN", None)
env.pop("BRIDGE_ADDR", None)
env.pop("WAYLAND_DISPLAY", None)
env.pop("DBUS_SESSION_BUS_ADDRESS", None)
(tmp / "run").mkdir(mode=0o700)
events = []


class Fixture(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path.startswith("/event?"):
            events.append(urllib.parse.unquote(self.path.split("?")[1]))
        elif self.path == "/tasks":
            self.path = "/test/tasks.html"
            return super().do_GET()
        elif self.path == "/":
            self.path = "/test/catalog.html"
            return super().do_GET()
        self.send_response(204)
        self.end_headers()


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
threading.Thread(target=server.serve_forever, daemon=True).start()
url = "http://127.0.0.1:" + str(server.server_port) + "/"
xvfb = sp.Popen(
    ["Xvfb", "-displayfd", "1", "-screen", "0", "1450x950x24", "-nolisten", "tcp"],
    stdout=sp.PIPE,
)
env["DISPLAY"] = ":" + xvfb.stdout.readline().decode().strip()
d = display.Display(env["DISPLAY"])


def pause(t=0.4):
    time.sleep(t)


def wait_until(condition, timeout=3):
    end = time.time() + timeout
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.05)
    return condition()


def key(*names):
    ks = [d.keysym_to_keycode(XK.string_to_keysym(n)) for n in names]
    assert all(ks), names
    for k in ks:
        xtest.fake_input(d, X.KeyPress, k)
    for k in reversed(ks):
        xtest.fake_input(d, X.KeyRelease, k)
    d.sync()
    pause(0.12)


def click(x, y):
    xtest.fake_input(d, X.MotionNotify, x=x, y=y)
    xtest.fake_input(d, X.ButtonPress, 1)
    xtest.fake_input(d, X.ButtonRelease, 1)
    d.sync()
    pause()


def shot(name="check"):
    pause(0.25)
    im = ImageGrab.grab(xdisplay=env["DISPLAY"])
    im.save(artifacts / (name + ".png"))
    return im


def launch():
    sp.run(["node", "scripts/register.mjs", "install", browser], env=env, check=True)
    if browser == "firefox":
        (tmp / "ff-profile").mkdir(exist_ok=True)
        cmd = [
            "node_modules/.bin/web-ext",
            "run",
            "--source-dir",
            "dist/firefox",
            "--firefox",
            shutil.which("firefox"),
            "--start-url",
            url,
            "--no-reload",
            "--firefox-profile",
            str(tmp / "ff-profile"),
            "--keep-profile-changes",
            "--pref",
            "browser.shell.checkDefaultBrowser=false",
            "--pref",
            "browser.startup.homepage_override.mstone=ignore",
        ]
    else:
        binary = (
            sp.check_output(
                ["node", "-p", 'require("playwright").chromium.executablePath()'],
                text=True,
            ).strip()
            if browser == "chrome-test"
            else "google-chrome"
        )
        if browser == "chromium":
            binary = os.getenv("CHROMIUM_BIN", "chromium")
        cmd = [
            binary,
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-sync",
            "--disable-gpu",
            "--password-store=basic",
            "--window-position=0,0",
            "--window-size=1440,940",
        ]
        if browser in ("chromium", "chrome-test"):
            cmd += ["--load-extension=" + str(root / "dist/chromium")]
        cmd += [url]
    return sp.Popen(cmd, env=env, start_new_session=True, stdout=log, stderr=log)


def focus():
    for w in d.screen().root.query_tree().children:
        if w.get_attributes().map_state == 2 and w.get_geometry().width > 700:
            w.set_input_focus(X.RevertToParent, X.CurrentTime)
            d.sync()


def panel():
    key("Control_L", "Shift_L", "7")
    pause(0.8)


def typein(s):
    for ch in s:
        sym = {
            ".": "period",
            "/": "slash",
            ":": "semicolon",
            "-": "minus",
            "_": "minus",
        }.get(ch, ch.lower())
        k = d.keysym_to_keycode(XK.string_to_keysym(sym))
        shift = d.keysym_to_keycode(XK.string_to_keysym("Shift_L"))
        if ch in ":_" or ch.isupper():
            xtest.fake_input(d, X.KeyPress, shift)
        xtest.fake_input(d, X.KeyPress, k)
        xtest.fake_input(d, X.KeyRelease, k)
        if ch in ":_" or ch.isupper():
            xtest.fake_input(d, X.KeyRelease, shift)
        d.sync()
    pause()


def install_stable():
    key("Control_L", "t")
    typein("chrome://extensions")
    key("Return")
    pause(1)
    click(1412, 114)
    click(88, 170)
    pause()
    key("Control_L", "l")
    typein(str(root / "dist/chromium"))
    shot("picker")
    click(1070, 800)
    pause(2)
    shot("loaded")
    focus()
    key("Control_L", "w")
    pause()
    focus()


def locate(rgb, minimum=0):
    # Move off the panel before sampling base colors. The pointer can still be
    # hovering over the previous approval button after a state transition.
    xtest.fake_input(d, X.MotionNotify, x=700, y=750)
    d.sync()
    for _ in range(12):
        im = shot()
        pixels = im.load()
        left, right = (0, 322) if browser == "firefox" else (1070, 1430)
        cluster = []
        for y in range(max(120, minimum), 950, 2):
            line = [x for x in range(left, right, 2) if pixels[x, y] == rgb]
            if len(line) >= 7:
                if cluster and y > cluster[-1][1] + 4:
                    cluster = []
                cluster.append((line[len(line) // 2], y))
                if len(cluster) >= 8:
                    return cluster[4]
    raise AssertionError(("button not found", rgb, minimum))


def primary():
    return locate((0, 103, 87), toggle[1] + 55)


def sock():
    return list((tmp / "run" / "browser-bridge").glob("*.sock"))


def receive(timeout=6):
    assert select.select([agent.stdout], [], [], timeout)[0], "client timed out"
    line = agent.stdout.readline()
    assert line, "client disconnected"
    return json.loads(line)


def send(obj):
    agent.stdin.write(json.dumps({"jsonrpc": "2.0", **obj}) + "\n")
    agent.stdin.flush()


def connect(mode):
    global agent, mcp
    mcp = mode == "mcp"
    client_env = env.copy()
    if mode == "tcp":
        client_env["BRIDGE_ADDR"] = next(iter(doctor()["addresses"].values()))
    agent = sp.Popen(
        ["target/release/bridge-mcp"] if mcp else ["target/release/bridge", "session"],
        env=client_env,
        stdin=sp.PIPE,
        stdout=sp.PIPE,
        text=True,
    )
    if mcp:
        send(
            {
                "id": 0,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {"name": "catalog", "version": "1"},
                },
            }
        )
        assert receive()["result"]["capabilities"] == {"tools": {}}
        send({"method": "notifications/initialized"})
        send({"method": "tools/list", "id": 1})
        assert len(receive()["result"]["tools"]) == len(json.loads((root / "protocol/methods.json").read_text())) + 1
        send({"method": "tools/call", "params": {"name": "bridge_connect"}, "id": 2})
        greet = json.loads(receive()["result"]["content"][0]["text"])
    else:
        greet = receive()
    assert greet["method"] == "paired" and len(greet["params"]["phrase"]) == 8
    shot("connected")
    click(*primary())
    pause(0.8)
    print(mode, "paired, shared", flush=True)


serial = 10


def request(method, params={}):
    global serial
    serial += 1
    if mcp:
        send(
            {
                "method": "tools/call",
                "params": {"name": method.replace(".", "_"), "arguments": params},
                "id": serial,
            }
        )
    else:
        send({"method": method, "params": params, "id": str(serial)})


def result(timeout=6):
    r = receive(timeout)
    assert str(r["id"]) == str(serial)
    if mcp:
        content = r["result"]["content"][0]
        if content["type"] == "image":
            return {"image": content["data"]}
        r = json.loads(content["text"])
    if "error" in r:
        return r["error"]["message"]
    return r["result"]


def run(method, params={}):
    request(method, params)
    return result()


def image(name="shot"):
    import base64

    data = base64.b64decode(run("page.screenshot")["image"], validate=True)
    return Image.open(io.BytesIO(data))


def doctor():
    return json.loads(sp.check_output(["target/release/bridge", "doctor"], env=env))


def benchmark():
    # Task semantics adapted from MiniWoB++ and Kimi's documented workflows.
    # Only the offline page records effects. A positive RPC result alone never scores.
    from statistics import median

    click(*toggle)
    addr = next(iter(doctor()["addresses"].values()))
    assert addr.startswith("127.0.0.1:")
    report = {"cases": {}, "status_ms": {}}

    def verify(name, condition):
        assert condition, name
        report["cases"][name] = True
        print("PASS", name, flush=True)

    for mode in ("cli", "tcp"):
        connect(mode)
        timings = []
        for i in range(110):
            before = time.perf_counter_ns()
            request("browser.status")
            assert result()["shared"]
            if i >= 10:
                timings.append((time.perf_counter_ns() - before) / 1e6)
        report["status_ms"][mode] = {
            "p50": median(timings),
            "p95": sorted(timings)[94],
            "n": len(timings),
            "raw": timings,
        }
        if mode == "cli":
            agent.stdin.close()
            agent.wait(3)
            pause()
    initial = run("page.snapshot")
    verify(
        "kimi.read-table",
        any("Ocean Atlas" in line and "Books" in line for line in initial["lines"]),
    )
    assert run("page.navigate", {"url": url + "tasks"})["dispatched"]
    snap = run("page.snapshot")
    verify("kimi.navigate", "Practice tasks" in snap["lines"])
    nodes = {i["label"]: i["ref"] for i in snap["controls"]}
    verify(
        "playwright.actionability",
        set(nodes) == {"Name", "Destination", "no", "Ok", "okay", "ONE", "TWO"},
    )
    for value in ["Betty", "Ferne", "Helli"]:
        prior = len(events)
        run("page.select", {"ref": nodes["Destination"], "value": value})
        verify(
            "choose-list." + value,
            wait_until(lambda p=prior, v=value: events[p:] == ["chose " + v]),
        )
    for value in ["Ignacio", "Marcella", "北斗星 ✨"]:
        prior = len(events)
        run("page.fill", {"ref": nodes["Name"], "value": value})
        verify(
            "enter-text." + value,
            wait_until(lambda p=prior, v=value: events[p:] == ["entered " + v]),
        )
    for label in ["Ok", "no", "okay"]:
        prior = len(events)
        run("page.click", {"ref": nodes[label]})
        verify(
            "click-button." + label,
            wait_until(lambda p=prior, l=label: events[p:] == ["clicked " + l]),
        )
    prior = len(events)
    for label in ["ONE", "TWO"]:
        run("page.click", {"ref": nodes[label]})
    verify(
        "click-button-sequence",
        wait_until(lambda: events[prior:] == ["clicked ONE", "clicked TWO"]),
    )
    verify("kimi.read-after-change", "clicked TWO" in run("page.snapshot")["lines"])
    img = image()
    verify(
        "kimi.screenshot", img.width > 600 and img.height > 400 and img.format == "JPEG"
    )
    verify("kimi.text", "Practice tasks" in run("page.text")["text"])
    verify("kimi.html", "<h1>Practice tasks</h1>" in run("page.html")["html"])
    verify(
        "kimi.eval",
        run(
            "page.eval",
            {"code": "return {title: document.title, future: await Promise.resolve(7)}"},
        )
        == {"title": "Local task set", "future": 7},
    )
    nodes = {i["label"]: i["ref"] for i in run("page.snapshot")["controls"]}
    assert run("page.fill", {"ref": nodes["Name"], "value": "Ada"})["value"] == "Ada"
    run("page.key", {"key": "m"})
    verify(
        "kimi.keyboard",
        run("page.eval", {"code": "return document.querySelector('input').value"})
        == "Adam",
    )
    verify(
        "kimi.hover",
        run("page.hover", {"ref": nodes["Ok"]})["label"] == "Ok",
    )
    verify(
        "kimi.wait-timeout",
        run("page.wait", {"text": "absent text", "timeout": 250})["found"] is False,
    )
    assert run("page.navigate", {"url": url})["dispatched"]
    assert run("page.back")["dispatched"]
    verify("kimi.history", "Practice tasks" in run("page.snapshot")["lines"])
    print("Benchmarked", len(report["cases"]), "cases")
    agent.stdin.close()
    agent.wait(3)
    click(*toggle)
    assert not sock()
    (artifacts / "benchmark.json").write_text(json.dumps(report, indent=2) + "\n")


def catalog(mode):
    import base64

    connect(mode)
    request("browser.status")
    assert result()["shared"], "share failed"
    snap = run("page.snapshot")
    print("Controls", len(snap["controls"]), flush=True)
    controls = {v["label"]: v["ref"] for v in snap["controls"]}
    assert "Password" in controls and "Attachment" in controls
    params = {"ref": controls["Category"], "value": "Books"}
    assert run("page.select", params)["label"] == "Category"
    assert wait_until(lambda: events == ["select Books"]), events
    assert run("page.wait", {"text": "Showing books"})["found"]
    rows = run("page.snapshot")
    assert any("Ocean Atlas" in line for line in rows["lines"]) and not any(
        "Folk Songs" in line for line in rows["lines"]
    )
    print("Filtered", rows["lines"], flush=True)
    controls = {v["label"]: v["ref"] for v in rows["controls"]}
    snap = rows
    assert (
        run("page.fill", {"ref": controls["Password"], "value": "s3cret"})["value"]
        == "s3cret"
    )
    assert (
        run("page.fill", {"ref": controls["Search"], "value": "Atlas"})["label"]
        == "Search"
    )
    duplicates = [v for v in snap["controls"] if v["label"] == "Duplicate"]
    assert len(duplicates) == 2
    assert run("page.click", {"ref": duplicates[0]["ref"]})["label"] == "Duplicate"
    assert run("page.click", {"ref": controls["More"]})["label"] == "More"
    assert wait_until(
        lambda: events == ["select Books", "fill Atlas", "more"]
    ), events
    uploaded = run(
        "page.upload",
        {
            "ref": controls["Attachment"],
            "name": "note.txt",
            "type": "text/plain",
            "data": "aGVsbG8=",
        },
    )
    assert uploaded["files"][0]["name"] == "note.txt"
    assert wait_until(lambda: events[-1:] == ["upload note.txt 5"]), events
    assert (
        run("page.eval", {"code": "return document.querySelectorAll('table tr').length"})
        >= 3
    )
    click(700, 710)
    key("F4")
    pause()
    picture = run("page.screenshot")
    data = base64.b64decode(picture["image"], validate=True)
    Image.open(io.BytesIO(data)).verify()
    print(mode, "image verified", len(data), flush=True)
    assert len(data) > 262144
    request("page.wait", {"text": "never appears", "timeout": 8000})
    pause(0.5)
    click(*toggle)
    assert not sock()
    assert select.select([agent.stdout], [], [], 3)[0]
    if mcp:
        assert result() == "Disconnected"
    else:
        assert not agent.stdout.readline()
    agent.stdin.close()
    agent.wait(4)
    print(mode, "Stop cancelled pending wait", flush=True)


def settings_test():
    import socket

    # Endpoint and authentication changes use the actual settings form.
    settings = (toggle[0] + 6, toggle[1] - (68 if browser == "firefox" else 80))
    with socket.socket() as temp:
        temp.bind(("127.0.0.1", 0))
        custom_port = temp.getsockname()[1]
    click(*settings)
    shot("settings")
    key("Tab")
    key("Tab")
    key("Control_L", "a")
    typein(str(custom_port))
    for _ in range(4):
        key("Tab")
    key("Return")
    pause()
    click(*toggle)
    status = doctor()
    endpoint = "127.0.0.1:" + str(custom_port)
    assert list(status["addresses"].values()) == [endpoint], status
    for extra in [{}, {"BRIDGE_ADDR": endpoint}]:
        command = sp.run(
            ["target/release/bridge", "session"],
            env={**env, **extra, "BRIDGE_TOKEN": "00" * 32},
            capture_output=True,
            timeout=2,
        )
        assert command.returncode and b"Token rejected" in command.stderr, command.stderr
    click(*settings)
    shot("locked")
    key("Escape")
    click(*toggle)
    assert not sock()
    click(*settings)
    key("Tab")
    key("End")
    key("Tab")
    key("space")
    for _ in range(3):
        key("Tab")
    key("Return")
    pause()
    click(*toggle)
    assert list(doctor()["addresses"].values()) == [None]
    click(*toggle)
    click(*settings)
    for _ in range(4):
        key("Tab")
    key("Return")
    shot("defaults")
    key("Tab")
    key("Return")
    pause()
    click(*toggle)
    endpoint = next(iter(doctor()["addresses"].values()))
    assert endpoint.startswith("127.0.0.1:")
    connect("tcp")
    request("browser.status")
    assert result()["shared"]
    click(*toggle)
    agent.stdin.close()
    agent.wait(3)
    assert not sock()
    print(
        "PASS fixed port, required token, Unix only, defaults and automatic TCP connection"
    )


def session_tests():
    from contextlib import ExitStack

    def next_message(proc):
        assert select.select([proc.stdout], [], [], 4)[0], "client timed out"
        return json.loads(proc.stdout.readline())

    def open_client(stack, tcp=False):
        extra = (
            {"BRIDGE_ADDR": next(iter(doctor()["addresses"].values()))} if tcp else {}
        )
        c = sp.Popen(
            ["target/release/bridge", "session"],
            env={**env, **extra},
            stdin=sp.PIPE,
            stdout=sp.PIPE,
            stderr=sp.PIPE,
            text=True,
        )
        stack.enter_context(c)
        stack.callback(c.terminate)
        return c

    def busy(c):
        assert c.wait(3) != 0 and "BUSY" in c.stderr.read()

    def query(c, method="browser.status"):
        c.stdin.write(
            json.dumps(dict(id="same", method=method, params={}, jsonrpc="2.0")) + "\n"
        )
        c.stdin.flush()
        return next_message(c)

    def configure_limit():
        click(toggle[0] + 6, toggle[1] - (68 if browser == "firefox" else 80))
        for _ in range(4):
            key("Tab")
        key("Control_L", "a")
        typein("2")
        shot("limit")
        key("Return")
        pause()

    with ExitStack() as stack:
        click(*toggle)
        first = open_client(stack)
        assert next_message(first)["method"] == "paired"
        assert not query(first)["result"]["shared"]
        assert query(first, "page.snapshot")["error"]["message"] == "NO_SHARED_TAB"
        busy(open_client(stack, True))
        click(*toggle)
        first.stdin.close()
        first.wait(3)
        configure_limit()
        click(*toggle)
        click(*primary())
        pause(0.8)
        a = open_client(stack)
        greeting = next_message(a)
        assert greeting["method"] == "paired"
        assert query(a)["result"]["shared"]
        b = open_client(stack, True)
        second = next_message(b)
        assert (
            second["method"] == "paired"
            and second["params"]["phrase"] != greeting["params"]["phrase"]
        )
        assert not query(b)["result"]["shared"]
        assert query(b, "page.snapshot")["error"]["message"] == "NO_SHARED_TAB"
        assert query(a)["result"]["shared"]
        busy(open_client(stack))
        shot("two-sessions")
        a.stdin.close()
        a.wait(3)
        pause(0.4)
        replacement = open_client(stack)
        assert next_message(replacement)["method"] == "paired"
        assert not query(replacement)["result"]["shared"]
        assert not query(b)["result"]["shared"]
        click(*toggle)
        for c in (b, replacement):
            c.stdin.close()
            c.wait(3)
        assert not sock()
    print("PASS automatic connections, pre-connection share, shared limit, slot reuse, isolation")


def edge_cases():
    click(*toggle)
    connect("cli")
    assert run("tabs.list")["origin"] == url.rstrip("/")
    request("page.navigate", {"url": "about:blank"})
    assert result() == "INVALID_URL"
    snap = run("page.snapshot")
    controls = {v["label"]: v["ref"] for v in snap["controls"]}
    started = time.time()
    request("page.click", {"ref": controls["Slow"]})
    reply = result(timeout=20)
    elapsed = time.time() - started
    assert reply == "TIMEOUT", reply
    assert elapsed < 30, elapsed
    assert wait_until(lambda: "slow done" in events, 6)
    events.clear()
    click(700, 690)
    key("F2")
    pause()
    request("page.click", {"ref": controls["More"]})
    assert result() == "STALE_REF" and wait_until(lambda: events == ["replaced"])
    assert run("page.scroll", {"dy": 150})["dy"] == 150
    assert run("tabs.create", {"url": url})["created"]
    key("Control_L", "Tab")
    pause()
    assert run("page.scroll", {"dy": 10})["dy"] == 10
    img = image()
    img.load()
    assert img.width > 600
    assert run("page.navigate", {"url": url + "tasks"})["dispatched"]
    assert "Practice tasks" in run("page.snapshot")["lines"]
    assert run("page.back")["dispatched"]
    assert "Sample catalog" in run("page.snapshot")["lines"]
    assert run("page.forward")["dispatched"]
    assert "Practice tasks" in run("page.snapshot")["lines"]
    assert run("page.reload")["dispatched"]
    assert "Practice tasks" in run("page.snapshot")["lines"]
    assert run("page.text")["text"].count("Practice tasks") >= 1
    assert "<h1>Practice tasks</h1>" in run("page.html")["html"]
    assert run("page.eval", {"code": "return 6 * 7"}) == 42
    assert run("tabs.close")["dispatched"]
    pause()
    request("browser.status")
    assert not result()["shared"]
    panel()
    pause()
    click(*primary())
    pause(0.8)
    request("browser.status")
    assert result()["shared"]
    click(*toggle)
    agent.stdin.close()
    agent.wait(4)
    assert not sock()
    print(
        "PASS changed target, scroll, background tab, navigation history, tab management, eval"
    )


def pipeline():
    import hashlib
    import hmac
    import socket

    click(*toggle)
    click(*primary())
    pause(0.8)
    status = doctor()
    label = status["instances"][0]
    address = status["addresses"][label]
    token = (tmp / "run" / "browser-bridge" / (label + ".token")).read_text().strip()
    ip, port = address.rsplit(":", 1)
    with socket.create_connection((ip.strip("[]"), int(port)), timeout=5) as raw:
        f = raw.makefile("rb")
        hello = json.loads(f.readline())
        challenge = hello["params"]["challenge"]
        proof = hmac.new(
            token.encode(), challenge.encode(), hashlib.sha256
        ).hexdigest()
        raw.sendall(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "method": "bridge.connect",
                    "params": {"challenge": challenge, "proof": proof},
                }
            ).encode()
            + b"\n"
        )
        assert json.loads(f.readline())["method"] == "paired"
        for q in [
            {"jsonrpc": "2.0", "id": "p1", "method": "browser.status", "params": {}},
            {"jsonrpc": "2.0", "id": "p2", "method": "page.snapshot", "params": {}},
        ]:
            raw.sendall(json.dumps(q).encode() + b"\n")
        got = {}
        while len(got) < 2:
            r = json.loads(f.readline())
            got[r["id"]] = r
        assert got["p1"]["result"]["shared"]
        assert any("Ocean Atlas" in line for line in got["p2"]["result"]["lines"])
        shot("pipeline")
    click(*toggle)
    assert not sock()
    print("PASS two pipelined requests returned without loss", flush=True)


def profiles():
    # Use two independent browsers with different profile directories but a common XDG runtime.
    click(*toggle)
    first = sock()[0]
    other = tmp / "other"
    other.mkdir(mode=0o700)
    other_env = {**env, "HOME": str(other), "XDG_CONFIG_HOME": str(other / ".config")}
    sp.run(
        ["node", "scripts/register.mjs", "install", "chrome-test"],
        env=other_env,
        check=True,
    )
    display2 = sp.Popen(
        ["Xvfb", "-displayfd", "1", "-screen", "0", "1450x950x24", "-nolisten", "tcp"],
        stdout=sp.PIPE,
    )
    other_env["DISPLAY"] = ":" + display2.stdout.readline().decode().strip()
    second = None
    try:
        binary = sp.check_output(
            ["node", "-p", 'require("playwright").chromium.executablePath()'], text=True
        ).strip()
        second = sp.Popen(
            [
                binary,
                "--no-first-run",
                "--disable-gpu",
                "--window-size=1440,940",
                "--window-position=0,0",
                "--load-extension=" + str(root / "dist/chromium"),
                url,
            ],
            env=other_env,
            start_new_session=True,
            stdout=log,
            stderr=log,
        )
        pause(4)
        x = display.Display(other_env["DISPLAY"])
        for w in x.screen().root.query_tree().children:
            if w.get_attributes().map_state == 2 and w.get_geometry().width > 700:
                w.set_input_focus(X.RevertToParent, X.CurrentTime)
                x.sync()
        keys = [
            x.keysym_to_keycode(XK.string_to_keysym(n))
            for n in ["Control_L", "Shift_L", "7"]
        ]
        for k in keys:
            xtest.fake_input(x, X.KeyPress, k)
        for k in reversed(keys):
            xtest.fake_input(x, X.KeyRelease, k)
        x.sync()
        pause(1)
        xtest.fake_input(x, X.MotionNotify, x=1380, y=240)
        xtest.fake_input(x, X.ButtonPress, 1)
        xtest.fake_input(x, X.ButtonRelease, 1)
        x.sync()
        pause(1)
        assert len(sock()) == 2
        assert (
            sp.run(
                ["target/release/bridge", "session"], env=env, stderr=sp.PIPE, timeout=2
            ).returncode
            != 0
        )
        peer = sp.Popen(
            ["target/release/bridge", "session", first.stem],
            env=env,
            stdin=sp.PIPE,
            stdout=sp.PIPE,
        )
        assert json.loads(peer.stdout.readline())["method"] == "paired"
        click(*toggle)
        peer.stdin.close()
        peer.wait(2)
        assert len(sock()) == 1 and first not in sock()
        with sp.Popen(
            ["target/release/bridge", "session"],
            env=env,
            stdin=sp.PIPE,
            stdout=sp.PIPE,
            stderr=sp.PIPE,
        ) as c:
            assert json.loads(c.stdout.readline())["method"] == "paired"
            c.terminate()
        print("PASS independent browser instances, explicit selection and isolation")
    finally:
        if second and second.poll() is None:
            os.killpg(second.pid, signal.SIGTERM)
        pause(0.6)
        display2.terminate()
        display2.wait()


def lifecycle():
    global proc, toggle
    reg = next(
        (tmp / (".mozilla" if browser == "firefox" else ".config")).rglob(
            "local.browser_bridge.json"
        )
    )
    original = reg.read_text()
    reg.unlink()
    click(*toggle)
    pause()
    assert not sock()
    spec = json.loads(original)
    if browser == "firefox":
        spec["allowed_extensions"] = ["wrong@local.invalid"]
    else:
        spec["allowed_origins"] = ["chrome-extension://" + "a" * 32 + "/"]
    reg.write_text(json.dumps(spec))
    click(*toggle)
    pause()
    assert not sock()
    reg.write_text(original)
    key("space")
    pause(0.8)
    assert len(sock()) == 1, "keyboard toggle failed"
    first = sock()[0]
    # Native Messaging only. Closing the panel must not own the host lifetime.
    click(*((304, 113) if browser == "firefox" else (1412, 109)))
    assert shot("closed").getpixel((toggle[0] - 20, toggle[1])) != (32, 178, 139)
    print("Waiting past background idle timeout", flush=True)
    pause(35)
    assert sock() == [first]
    focus()
    panel()
    agent = sp.Popen(
        ["target/release/bridge", "session"], env=env, stdout=sp.PIPE, stdin=sp.PIPE
    )
    try:
        assert json.loads(agent.stdout.readline())["method"] == "paired"
    finally:
        agent.stdin.close()
        agent.wait(3)
    click(*toggle)
    assert not sock()
    click(*toggle)
    assert len(sock()) == 1
    os.killpg(proc.pid, signal.SIGTERM)
    proc.wait(5)
    pause(1)
    for f in sock():
        import socket

        with socket.socket(socket.AF_UNIX) as c:
            assert c.connect_ex(str(f)) != 0
    proc = launch()
    pause(5)
    focus()
    panel()
    toggle = locate((114, 133, 132))
    assert not json.loads(
        sp.check_output(["target/release/bridge", "doctor"], env=env)
    )["instances"]
    click(*toggle)
    assert len(sock()) == 1
    click(*toggle)
    assert not sock()
    print("PASS installation recovery, idle close, restart and stop", flush=True)


log = open(artifacts / "browser.log", "w")
proc = launch()
try:
    pause(5)
    focus()
    if browser == "chrome":
        install_stable()
    panel()
    toggle = locate((114, 133, 132))
    assert not sock()
    print("Toggle", toggle, flush=True)
    shot("off")
    if "sessions" in sys.argv:
        session_tests()
    if "pipeline" in sys.argv:
        pipeline()
    if "settings" in sys.argv:
        settings_test()
    if "benchmark" in sys.argv:
        benchmark()
    if "edge" in sys.argv:
        edge_cases()
    if "profiles" in sys.argv:
        profiles()
    if "lifecycle" in sys.argv:
        lifecycle()
    if "pi" in sys.argv:
        from provider import start_pi

        click(*toggle)
        click(*primary())
        pause(0.8)
        agent, calls, model = start_pi(env, tmp, root)
        out = agent.communicate(timeout=15)[0]
        print(out, calls, events)
        assert (
            agent.returncode == 0
            and "Verified Ocean Atlas" in out
            and wait_until(lambda: events == ["select Books"])
        )
        model.shutdown()
        click(*toggle)
        assert not sock()
    for mode in [] if len(sys.argv) > 2 else ["cli", "mcp"]:
        click(*toggle)
        pause()
        assert len(sock()) == 1
        catalog(mode)
        if mode == "cli":
            events.clear()
            click(720, 690)
            key("Control_L", "r")
            pause(0.6)
            panel()
            toggle = locate((114, 133, 132))
    print("PASS", browser, flush=True)
finally:
    shot("last")
    if "agent" in globals() and agent.poll() is None:
        agent.terminate()
    if proc.poll() is None:
        os.killpg(proc.pid, signal.SIGTERM)
    pause(0.6)
    xvfb.terminate()
    xvfb.wait()
