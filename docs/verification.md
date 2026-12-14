# Linux verification

The tests use disposable profiles, the [sample catalog](../test/catalog.html), the [practice page](../test/tasks.html) and the actual release executables. The browser test driver uses Xvfb to operate the toolbar and extension panels; no human approval clicks are needed because connections are automatic by default. Normal clients need no display access or remote debugging port. Only the test fixtures serve HTTP on loopback. The [production host](../crates/native-host/src/listener.rs) uses a private Unix socket and, by default, a loopback TCP listener with a per-run random token.

## Reproduce the checks

Build with `npm ci` and run `npm test`. This runs the same [contract examples](../test/messages.json) in Rust and TypeScript, then exercises the native host. For the [browser suite](../test/browser.py), use Linux, Xvfb, Node.js 24, Python with [the browser test dependencies](../test/requirements.txt), and the desired browsers. The Pi run also needs Pi on PATH. Use a virtual environment for Python dependencies.

```sh
python -m pip install -r test/requirements.txt
npx playwright install chromium
export BRIDGE_EVIDENCE="$PWD/dist/validation"
npm run test:panel
npm run verify -- chrome-test
npm run verify -- chrome-test edge
npm run verify -- chrome-test lifecycle
npm run verify -- chrome-test pi
npm run verify -- chrome-test settings
npm run verify -- chrome-test sessions
npm run verify -- chrome-test pipeline
npm run verify -- chrome-test benchmark
npm run verify -- chrome-test profiles
```

Replace `chrome-test` with `chrome`, `chromium` or `firefox` for all browser runs except profiles. Set `CHROMIUM_BIN` if the Chromium executable has another name. The two-profile case requires Chrome for Testing. On a Linux host with subordinate UIDs and GIDs, run `python test/isolation.py` to test a second identity. These are desktop UI tests. The [driver](../test/browser.py) assumes default scaling, a 1450×950 virtual display and the Fedora file picker for stable Chrome. The Playwright download provides Chrome for Testing. Actual Chromium was tested separately.

Set `BRIDGE_EVIDENCE` before starting the driver to retain screenshots and per-browser `benchmark.json` files. The [panel suite](../test/panel.mjs) always writes screenshots to `dist/validation/layout`. The shortcut `npm run benchmark` runs the Chrome for Testing benchmark.

## What was checked

| Check | Evidence |
| --- | --- |
| Panel | [Playwright and axe-core](../test/panel.mjs) checked 24 renderings of the built panel with simulated extension messages. Six states at four sizes, 260–480 px wide, included two light and two dark layouts. No horizontal overflow, script errors or violations of the selected WCAG 2.0/2.1 A and AA rules were detected. The suite also checks settings defaults and validation, the `token@ip:port/session` connection string, session selection, pre-connection share, unshare, disconnect and text escaping. Manual accessibility testing remains open. |
| Settings | The [real sidebar](../test/browser.py) accepted a fixed port, rejected a wrong explicit token on each transport, switched to Unix only, restored defaults and connected over IPv4 with automatic token discovery. [Host tests](../test/host.py) also checked the 0600 token file and its removal, automatic same-account token discovery, explicit wrong-token rejection, `token@ip:port/session` and `token@unix/session` connection strings, IPv6, invalid settings, port conflict, incomplete connections and listener shutdown. |
| L1–L2 | [Lifecycle test](../test/browser.py) starts Off, exercises missing and incorrect registration, repairs it, enables by keyboard, closes the sidebar for 35 seconds, reconnects a client, stops, restarts the browser while enabled and checks Off. Firefox uses a temporary add-on in a reused test profile. |
| L3 | [Host tests](../test/host.py) cover interrupted startup, 100 clean cycles with a two-second limit per stop, idle pipes, forced termination, stale endpoints and clean exit. The 100 cycles measure host shutdown directly. |
| A1–A2 | [UID isolation](../test/isolation.py) checked Unix socket denial for a second mapped user. With token authentication on, other local accounts cannot read the token in the 0700 runtime directory; with it off, any local process can initiate a TCP connection. [Host tests](../test/host.py) verify directory, socket and token modes, malformed traffic, token failures, an extra same-user client, disconnects and stale replies. [Session tests](../test/browser.py) verify automatic connections without confirmation prompts, a shared limit across TCP and Unix, slot reuse, pre-connection share takeover and isolation between two sessions; the [profile test](../test/browser.py) checks two browser profiles sharing one runtime directory. |
| B1–B2 | [Catalog, edge and benchmark tests](../test/browser.py) cover unfiltered snapshots including password and file fields, immediate execution without prompts, exact duplicate-control selection, stale references after replacement, fills, selects, clicks, hover, keyboard input, scroll, waits, file upload, text/html/eval, screenshots, background-tab operation, navigation history and reload, tab creation, closing the shared tab, rejected internal URLs and Stop while a wait is pending. A deliberately blocking write returns `TIMEOUT` after the 15-second operation deadline, not `OUTCOME_UNKNOWN` and not a 60-second approval timeout. |
| B3 | [Wire tests](../test/host.py) exercise malformed input, partial reads, duplicate request ids, two requests outstanding at once, UTF-8 at the 256 KiB boundary and a stalled receiver. The [pipeline test](../test/browser.py) sends two requests before reading either response and receives both. [Browser tests](../test/browser.py) decode JPEGs larger than one message. |
| X1–X2 | The [local client](../test/browser.py) repeats the workflow through CLI and MCP. The separate [Pi fixture](../test/provider.py) supplies scripted model responses locally. Pi discovers all 23 MCP tools, connects, obtains a snapshot, selects Books using the returned reference and verifies Ocean Atlas remains while Folk Songs disappears. |

## Limits of the evidence

The [fixture](../test/catalog.html) contains no real account, credentials or third-party content. These tests do not establish unrestricted browser parity or behavior on every web application. `page.eval` runs in the page's main world and is rejected with `EVAL_BLOCKED` on pages with a restrictive CSP; the test fixture serves no CSP. Synthetic DOM events have `isTrusted` false. Screenshots cover the visible viewport only. The extension requests `<all_urls>` host permissions so navigation keeps the shared tab operable. The [UID test](../test/isolation.py) used a second mapped Linux identity inside an unprivileged namespace. It verifies access denial on the live Unix socket. It does not simulate a compromised desktop account. No external model was called. The [Pi run](../test/provider.py) tests real tool dispatch with a deterministic provider. Independent model reasoning was outside this test.

## Browser results on Fedora 45, x86-64

| Browser | Catalog via CLI and MCP | Edge cases | Lifecycle | Pi 1.10.0 | Settings | Sessions | Pipeline | Benchmark |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Google Chrome 157.0.8103.50 | Passed | Passed | Passed | Passed | Passed | Passed | Passed | 22/22 |
| Chromium 159.0.8154.58 | Passed | Passed | Passed | Passed | Passed | Passed | Passed | 22/22 |
| Chrome for Testing 160.0.8195.19 | Passed | Passed | Passed | Passed | Passed | Passed | Passed | 22/22 |
| Firefox 162.0 | Passed | Passed | Passed | Passed | Passed | Passed | Passed | 22/22 |

Results are from [real browser windows under Xvfb](../test/browser.py) with the [scripted Pi provider](../test/provider.py). Chrome loaded the unpacked extension through its graphical file chooser. Firefox used web-ext. Chromium and Chrome for Testing used the unpacked-extension launch option only for the test. The separate profile-isolation test passed with two Chrome for Testing instances. The development bundles are unsigned. Store distribution, sandboxed browser packages and other operating systems remain unverified.

## Offline benchmark

The [benchmark driver](../test/browser.py) runs 22 checks per browser over loopback TCP. The [practice page](../test/tasks.html) records changes independently of the RPC response. These are local adaptations of documented tasks. We did not run an upstream Kimi suite or compare speeds with Kimi.

- Four checks drawn from [Kimi’s documented workflows](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works) read a catalog row, navigate, read a changed page and decode a screenshot.
- Ten MiniWoB++ adaptations exercise [list choices](https://miniwob.farama.org/environments/choose-list/), [text entry](https://miniwob.farama.org/environments/enter-text/), [button labels](https://miniwob.farama.org/environments/click-button/) and [an ordered pair of clicks](https://miniwob.farama.org/environments/click-button-sequence/). Each task checks the exact recorded events, including Unicode input. These fixtures omit submission and use deterministic cases, so the results do not constitute a MiniWoB++ score.
- One check inspired by [Playwright actionability](https://playwright.dev/docs/actionability) compares the returned controls with the expected visible, enabled set. The page divides disabled, hidden, inert and invisible controls.
- Seven capability checks cover full text, HTML, main-world eval with a promise, keyboard insertion, hover events, wait timeout and navigation history.

The [recorded samples](benchmarks.json) time a warm `browser.status` round trip from the test driver through the release CLI and back. Each browser ran ten warmups and 100 measured calls per transport. The Unix series is named `cli` in the JSON. Each p95 is the 95th sorted value. Timings include local IPC and serialization and exclude connection setup and model latency.

| Browser | Cases | Unix p50 / p95 (ms) | TCP p50 / p95 (ms) |
| --- | --- | --- | --- |
| Google Chrome 157.0.8103.50 | 22/22 | 0.364 / 1.077 | 0.602 / 1.450 |
| Chromium 159.0.8154.58 | 22/22 | 0.785 / 1.090 | 1.516 / 2.078 |
| Chrome for Testing 160.0.8195.19 | 22/22 | 0.545 / 1.265 | 1.208 / 1.989 |
| Firefox 162.0 | 22/22 | 1.273 / 2.771 | 1.280 / 2.689 |
