# Linux verification

The tests use disposable profiles, the [sample catalog](../test/catalog.html) and the actual release executables. The browser test driver uses Xvfb to operate the toolbar and approve prompts. Normal clients need no display access or remote debugging port. Only the test fixtures serve HTTP on loopback. The [production host](../crates/native-host/src/listener.rs) uses a private Unix socket and, by default, a loopback TCP listener with token authentication off.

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
npm run verify -- chrome-test benchmark
npm run verify -- chrome-test profiles
```

Replace `chrome-test` with `chrome`, `chromium` or `firefox` for all browser runs except profiles. Set `CHROMIUM_BIN` if the Chromium executable has another name. The two-profile case requires Chrome for Testing. On a Linux host with subordinate UIDs and GIDs, run `python test/isolation.py` to test a second identity. These are desktop UI tests. The [driver](../test/browser.py) assumes default scaling, a 1450×950 virtual display and the Fedora file picker for stable Chrome. The Playwright download provides Chrome for Testing. Actual Chromium was tested separately.

Set `BRIDGE_EVIDENCE` before starting the driver to retain screenshots and per-browser `benchmark.json` files. The [panel suite](../test/panel.mjs) always writes screenshots to `dist/validation/layout`. The shortcut `npm run benchmark` runs the Chrome for Testing benchmark.

## What was checked

| Check | Evidence |
| --- | --- |
| Panel | [Playwright and axe-core](../test/panel.mjs) checked 32 renderings of the built panel with simulated extension messages. Eight states at four sizes, 260–480 px wide, included two light and two dark layouts. No horizontal overflow, script errors or violations of the selected WCAG 2.0/2.1 A and AA rules were detected. The suite also checks keyboard and pointer crops, text escaping, selected rows, token clearing and invalid ports. Manual accessibility testing remains open. |
| Settings | The [real sidebar](../test/browser.py) accepted a fixed port, rejected clients missing the required token on each transport, switched to Unix only, restored defaults and paired over IPv4. [Host tests](../test/host.py) also checked missing, incorrect and correct tokens, IPv6, invalid settings, port conflict, incomplete connections and listener shutdown. |
| L1–L2 | [Lifecycle test](../test/browser.py) starts Off, exercises missing and incorrect registration, repairs it, enables by keyboard, closes the sidebar for 35 seconds, reconnects a client, stops, restarts the browser while enabled and checks Off. Firefox uses a temporary add-on in a reused test profile. |
| L3 | [Host tests](../test/host.py) cover interrupted startup, 100 clean cycles with a two-second limit per stop, idle pipes, forced termination, stale endpoints and clean exit. The 100 cycles measure host shutdown directly. |
| A1–A2 | [UID isolation](../test/isolation.py) checked Unix socket denial for a second mapped user. Any local account can request TCP pairing when authentication is off. [Host tests](../test/host.py) verify directory and socket modes, unpaired traffic, an extra same-user client, disconnects and stale replies. [Profile test](../test/browser.py) starts two real browsers in separate profiles with one runtime directory, checks ambiguous selection and stops one while the other accepts a client. |
| B1–B2 | [Catalog and edge tests](../test/browser.py) check a denied action, approved menu selection, filtered rows, duplicate and replaced controls, excluded password field, click, text entry, scroll, wait, tab creation and closure, navigation, a rejected internal URL, capture cancellation on tab switch and Stop while a second change awaits approval. |
| B3 | [Wire tests](../test/host.py) exercise malformed input, partial reads, UTF-8 at the 256 KiB boundary and a stalled receiver. [Browser tests](../test/browser.py) decode approved JPEGs larger than one message. |
| X1–X2 | The [local client](../test/browser.py) repeats the workflow through CLI and MCP. The separate [Pi fixture](../test/provider.py) supplies scripted model responses locally. Pi discovers the MCP tools, connects, obtains a reviewed snapshot, selects Books using the returned reference and verifies Ocean Atlas remains while Folk Songs disappears. |

## Limits of the evidence

The [fixture](../test/catalog.html) contains no real account, credentials or third-party content. These tests do not establish unrestricted browser parity or behavior on every web application. The [UID test](../test/isolation.py) used a second mapped Linux identity inside an unprivileged namespace. It verifies access denial on the live Unix socket. It does not simulate a compromised desktop account. No external model was called. Codex CLI 0.177.4 accepted the stdio configuration in a temporary configuration directory. Its model did not run the task. The [Pi run](../test/provider.py) tests real tool dispatch with a deterministic provider. Independent model reasoning was outside this test.

## Browser results on Fedora 45, x86-64

| Browser | Catalog via CLI and MCP | Edge cases | Lifecycle | Pi 1.10.0 | Settings |
| --- | --- | --- | --- | --- | --- |
| Google Chrome 157.0.8103.50 | Passed | Passed | Passed | Passed | Passed |
| Chromium 159.0.8154.58 | Passed | Passed | Passed | Passed | Passed |
| Chrome for Testing 160.0.8195.19 | Passed | Passed | Passed | Passed | Passed |
| Firefox 162.0 | Passed | Passed | Passed | Passed | Passed |

Results are from [real browser windows under Xvfb](../test/browser.py) with the [scripted Pi provider](../test/provider.py). Chrome loaded the unpacked extension through its graphical file chooser. Firefox used web-ext. Chromium and Chrome for Testing used the unpacked-extension launch option only for the test. The separate profile-isolation test passed with two Chrome for Testing instances. The development bundles are unsigned. Store distribution, sandboxed browser packages and other operating systems remain unverified.

## Offline benchmark

The [benchmark driver](../test/browser.py) runs 15 checks per browser over loopback TCP. The [practice page](../test/tasks.html) records changes independently of the RPC response. These are local adaptations of documented tasks. We did not run an upstream Kimi suite or compare speeds with Kimi.

- Four checks drawn from [Kimi’s documented workflows](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works) read a catalog row, navigate, read a changed page and decode a screenshot.
- Ten MiniWoB++ adaptations exercise [list choices](https://miniwob.farama.org/environments/choose-list/), [text entry](https://miniwob.farama.org/environments/enter-text/), [button labels](https://miniwob.farama.org/environments/click-button/) and [an ordered pair of clicks](https://miniwob.farama.org/environments/click-button-sequence/). Each task checks the exact recorded events, including Unicode input. These fixtures omit submission and use deterministic cases, so the results do not constitute a MiniWoB++ score.
- One check inspired by [Playwright actionability](https://playwright.dev/docs/actionability) compares the controls returned by a snapshot with the expected visible, enabled set. The page includes hidden, invisible, inert and disabled controls.

The [recorded samples](benchmarks.json) time a warm `browser.status` round trip from the test driver through the release CLI and back. Each browser ran ten warmups and 100 measured calls per transport. The Unix series is named `cli` in the JSON. Each p95 is the 95th sorted value. The four browser runs overlapped. Timings include local IPC and serialization and exclude pairing, human review and model latency.

| Browser | Cases | Unix p50 / p95 (ms) | TCP p50 / p95 (ms) |
| --- | --- | --- | --- |
| Google Chrome 157.0.8103.50 | 15/15 | 0.484 / 0.711 | 0.669 / 0.974 |
| Chromium 159.0.8154.58 | 15/15 | 0.585 / 0.934 | 1.115 / 1.864 |
| Chrome for Testing 160.0.8195.19 | 15/15 | 0.435 / 0.703 | 0.790 / 1.212 |
| Firefox 162.0 | 15/15 | 1.148 / 2.230 | 1.306 / 2.613 |
