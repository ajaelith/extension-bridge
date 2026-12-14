"""Script the model boundary locally. Pi itself must discover and call the real MCP tools."""

import http.server
import json
import subprocess
import threading
import time


def start_pi(env, tmp, root):
    calls = []

    class Model(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            names = [t["function"]["name"] for t in data.get("tools", [])]
            step = len(calls)
            last = data["messages"][-1]["content"]
            print("Pi turn", step, names if not step else str(last)[:150], flush=True)
            if step == 0:
                method, args = "bridge_connect", {}
            elif step == 1:
                assert "phrase" in str(last)
                time.sleep(4)
                method, args = "page_snapshot", {}
            elif step == 2:
                result = json.loads(last)["result"]
                ref = next(
                    item["ref"]
                    for item in result["controls"]
                    if item["label"] == "Category"
                )
                method, args = "page_select", {"ref": ref, "value": "Books"}
            elif step == 3:
                assert "Category" in str(last)
                time.sleep(0.6)
                method, args = "page_snapshot", {}
            else:
                assert (
                    "Ocean Atlas" in str(last)
                    and "Showing books" in str(last)
                    and "Folk Songs" not in str(last)
                )
                method = None
            if method:
                name = next(n for n in names if n.endswith(method))
                delta = {
                    "role": "assistant",
                    "tool_calls": [
                        {
                            "type": "function",
                            "index": 0,
                            "id": "call_" + str(step),
                            "function": {"name": name, "arguments": json.dumps(args)},
                        }
                    ],
                }
            else:
                delta = {"role": "assistant", "content": "Verified Ocean Atlas"}
            calls.append(method)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for part, stop in [(delta, None), ({}, "tool_calls" if method else "stop")]:
                payload = dict(
                    id="fixture",
                    model="catalog",
                    object="chat.completion.chunk",
                    created=int(time.time()),
                    choices=[dict(index=0, delta=part, finish_reason=stop)],
                )
                self.wfile.write(("data: " + json.dumps(payload) + "\n\n").encode())
            self.wfile.write(b"data: [DONE]\n\n")

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    pi_env = {
        k: v
        for k, v in env.items()
        if k in ["PATH", "HOME", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "LANG"]
    }
    pi_env["PI_OFFLINE"] = "1"
    pi_env["PI_CODING_AGENT_DIR"] = str(tmp / ".pi/agent")
    subprocess.run(
        [
            "pi",
            "mcp",
            "add",
            "browser",
            "--exposure",
            "direct",
            "--",
            str(root / "target/release/bridge-mcp"),
        ],
        cwd=tmp,
        env=pi_env,
        check=True,
    )
    config = {
        "providers": {
            "fixture": {
                "baseUrl": f"http://127.0.0.1:{server.server_port}/v1",
                "api": "openai-completions",
                "apiKey": "unused",
                "models": [
                    {
                        "id": "catalog",
                        "name": "Catalog fixture",
                        "contextWindow": 64000,
                        "maxTokens": 1024,
                    }
                ],
            }
        }
    }
    (tmp / ".pi/agent/models.json").write_text(json.dumps(config))
    p = subprocess.Popen(
        [
            "pi",
            "--offline",
            "--no-session",
            "--no-builtin-tools",
            "--no-skills",
            "--no-context-files",
            "--provider",
            "fixture",
            "--model",
            "catalog",
            "-p",
            "Filter the sample catalog to Books and check the titles.",
        ],
        cwd=tmp,
        env=pi_env,
        stdout=subprocess.PIPE,
        text=True,
    )
    return p, calls, server
