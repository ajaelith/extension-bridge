# Browser Bridge construction plan

**Recommendation.** Build the switch and prove that it stops the service before adding page actions. Then take one ordinary task from the toolbar through a local client and back to the page. Use the same task to judge every browser adapter.

**First demonstration.** In an already open sample catalog, turn on the server, connect the terminal client, share the tab and select the Books filter. Turn the server off while a wait is pending. The filter remains visible, the pending wait never completes, and the client disconnects. This exercise combines the local-agent workflow in [Kimi’s guide](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works) with the lifecycle requirements in the project brief (§§5, 12).

## What to keep and what to change

| Proposal | Decision and reason | Proof |
| --- | --- | --- |
| Model the experience on Kimi Code | Use the toolbar, sidebar, local client and visible page actions from [Kimi Browser Extension](https://www.kimi.com/en/products/kimi-browser-extension). The public guide describes a local service and CDP. It does not establish the exact HTTP, WebSocket or daemon contract in §11. | Compare [six user outcomes](#browser-scope), independently of transport. |
| Extension starts a server | Keep one [native port per enabled session](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). The host provides a private Unix socket and a [configurable loopback listener](../crates/native-host/src/listener.rs). Browser launch flags, display automation and a login service are unnecessary. | L1–L3 |
| Chromium CDP first | Start with shared WebExtensions operations. Chrome [excludes `debugger` from optional permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions) and [shows a profile-wide warning during attachment](https://developer.chrome.com/docs/extensions/reference/api/debugger). Measure gaps before considering a separately packaged Chromium variant. | B1–B3 |
| OS identity authenticates the agent | Use [Linux `SO_PEERCRED`](https://man7.org/linux/man-pages/man7/unix.7.html) to check the account on Unix sockets. Loopback TCP permits other local accounts to initiate a connection unless token authentication rejects them. [Session token checks](../test/host.py) are on by default and the token is stored only in the private 0700 runtime directory. Bind authorization to one live client connection and one shared tab. | A1–A2 |
| CLI in P4, Firefox in P5 | Move a diagnostic CLI into P0 so every phase has a real consumer. Verify Firefox host lifetime in P0 because [Firefox uses a different background context](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background). Ship the full Firefox adapter later. | L1, X1–X2 |

## User experience

The toolbar action opens the control panel. Opening it leaves the server off until the user explicitly enables it. Keep **Stop** reachable even if no page is eligible or the selected tab has closed. Use a [text badge](https://developer.chrome.com/docs/extensions/reference/api/action) and a [keyboard-operable switch with a stable label](https://www.w3.org/WAI/ARIA/apg/patterns/switch/). The [Chrome panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) and [Firefox sidebar](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sidebar_action) display background state. Closing and reopening them must preserve a running session.

~~~text
Browser Bridge                       [Stop]
Local server                         [ On ]
Ready · 1 client                     [Disconnect]
Shared tab    Sample catalog         [Unshare]
              <site origin>
~~~

1. **Set up once.** Install the extension and companion separately. If the host is missing, show setup steps, a diagnostic and **Retry**. The extension cannot install its own native executable. [Mozilla’s installation model](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging) describes this boundary.
2. **Enable.** Show **Starting** until a compatible host confirms that it is listening. Show **Ready · No client** before any tab is shared. Starting the server alone gives the client no page access.
3. **Connect and share.** A fresh random token is generated per start and written with mode 0600 inside the private runtime directory; the panel presents the connection string as `token@ip:port/session` and accepts clients without confirmation. Invoke the toolbar action on the desired tab and choose **Share this tab**; sharing can happen before any client connects and the first client adopts it. Display the origin reported by the browser. [Host permissions](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) keep the shared tab operable across navigation.
4. **Operate.** Once a client is connected and a tab is shared, the connection is the authorization: all page requests run immediately without per-action approval. Page content is untrusted data, not an instruction source, and access is bounded to the shared tab. Follow the [MCP guidance on user control](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) and [Chrome guidance on untrusted content](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure).
5. **End.** Unsharing revokes page access and cancels queued actions. Disconnecting also removes the client. Turning off the server ends the entire session and removes the token file. An action already sent to the page may still complete. Report an unknown outcome if it cannot be verified.

## Components and ownership

~~~text
Terminal client ─────────┐
                         ├─ Unix or loopback TCP ─ Rust native host
Agent ─ MCP stdio server ┘                             │
                                                Native Messaging
                                                       │
Toolbar / panel ───────────────────────────── extension background
                                                       │
                                           shared page operations
                                                       │
                                         browser adapter → shared tab
~~~

Create each module with its first caller and test. These are proposed paths for the stack in §3 of the brief.

| Location | Responsibility and boundary |
| --- | --- |
| `extension/src/{ui,core}/` | Native HTML/CSS panels render state. TypeScript in the background manages the switch, drafts, session limits and request routing. Generate two MV3 manifests from a shared base. Chrome uses a service worker, Firefox an event page. [Background compatibility](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background) |
| `extension/src/{runtime,backends}/` | Shared operations, bounded waits and references above thin browser adapters. Use packaged, isolated scripts on the shared tab plus main-world eval. Require `nativeMessaging`, `activeTab`, `scripting` and HTTP/HTTPS host permissions so navigation keeps the page script available. [Chrome scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting) and [Firefox scripting](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/scripting/executeScript) |
| `protocol/`, `crates/protocol/`, `extension/src/transport/` | One versioned schema and shared valid and invalid examples. Check both Rust and TypeScript decoders against them. Keep [JSON-RPC envelopes](https://www.jsonrpc.org/specification) separate from transport framing. |
| `crates/native-host/` | Rust and Tokio own the listener, request routing, time limits and bounded transfers. No browser decisions, command execution or child service. Test shutdown with an idle input pipe because [Tokio standard input reads cannot be cancelled](https://docs.rs/tokio/latest/tokio/io/fn.stdin.html). |
| `crates/client/`, `crates/cli/`, `crates/mcp/` | Share discovery, connection handling and errors. The CLI supports interactive sessions. The MCP adapter translates [tool discovery and invocation](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) into the same proposals, with no separate privilege path. |
| `scripts/`, `test/`, `skills/` | Bundle with esbuild and [run TypeScript checks separately](https://esbuild.github.io/content-types/). Package per-browser installers, offline fixtures and a usage guide for supported clients. Add the guide once actual commands pass integration tests. |

## Service lifecycle

Use one host per enabled extension instance. [Chrome keeps the worker alive while the native port is open](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle). [Firefox background pages](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Background_scripts) have different idle rules. Keep all live grants in memory. Neither browser startup nor a CLI command may turn the switch on.

| Transition | Required behavior |
| --- | --- |
| Off → Starting | On a user gesture, allocate a new session generation and call `runtime.connectNative()` once in the background. Ignore duplicate starts. A returned port alone does not establish readiness. |
| Starting → Ready | Negotiate the protocol version, bind a fresh private endpoint, then acknowledge readiness. The panel displays the instance label. A missing host, mismatch, bind failure or timeout closes the port and shows an actionable error with the switch off. |
| Starting or Ready → Stopping | Immediately invalidate the generation, stop dispatch, cancel waits and discard late results. Ask the host to stop accepting clients, close existing connections and remove its endpoint. Bound the wait for acknowledgement, then disconnect the port. A late ready message cannot reverse Stop. |
| Stopping → Off | Clear the badge and page state. Report incomplete cleanup separately if the host never acknowledged. A subsequent start always uses a fresh generation. |
| Unexpected loss | On port loss, worker replacement or browser exit, invalidate access and return to Off. The host exits on end of input or transport failure. Never auto-reconnect. A client disconnect alone returns the live server to Ready with no client or shared tab. |

**Installation.** Generate user-level host registrations with an absolute executable path, an exact Chrome `allowed_origins` entry or Firefox `allowed_extensions` ID, and independent Chrome and Chromium install locations. Pin the [development extension ID](https://developer.chrome.com/docs/extensions/reference/manifest/key). Include install, diagnose, upgrade and uninstall checks against the [Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) and [Firefox](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging) manifests. Start with conventional Linux desktop packages. **TODO(verify)** Test sandboxed distributions before claiming support.

**Endpoint isolation.** Use a private directory under [`$XDG_RUNTIME_DIR`](https://specifications.freedesktop.org/basedir/latest/) with mode `0700` and a short, unique socket name per run with mode `0600`. Check the Unix peer account on both ends. If no safe directory is available, explain the setup problem. [Discovery](../crates/client/src/lib.rs) reports temporary instance labels and the active loopback address, if any. Require explicit selection when multiple instances exist. The CLI can report “no running instance” without starting anything.

**Listener settings.** To support local TCP clients, [default to 127.0.0.1, an automatic port, token authentication on, automatic connection and one session](../extension/src/settings.ts). Support an explicit port, IPv6 loopback, Unix-only mode and 1–8 sessions. Save settings while stopped in [browser-local storage](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/local). Generate a fresh token per run, write it to a 0600 file inside the 0700 runtime directory for same-account clients, and remove it on stop. Verify a [challenge response](../crates/protocol/src/lib.rs) with [HMAC](https://docs.rs/hmac/latest/hmac/) before connection on either transport. The [settings test](../test/browser.py) checks a custom port, token rejection, Unix-only mode and returning to defaults. The [host tests](../test/host.py) check token file permissions, automatic discovery, IPv6 and failure on conflicting or invalid addresses.

**Crash recovery.** A killed process can leave a [pathname socket](https://man7.org/linux/man-pages/man7/unix.7.html) behind. Ignore stale endpoints during discovery. Remove only confirmed inactive entries owned by this installation under an exclusive cleanup lock. Never replace a live socket. Test live access, process exit and filesystem cleanup separately.

## Browser scope

Use [Kimi’s published use cases](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works) as the comparison checklist. The following are **implemented outcomes** for Chrome and Firefox, exercised by [verification](verification.md).

| User outcome | Behavior | Limit or handoff |
| --- | --- | --- |
| Open a page | Navigate, go back/forward and reload while the tab remains shared; open background tabs from the client. | No implicit access to a tab that was never shared. |
| Click an element | Operate any referenced visible element with pointer, mouse and click events. Duplicate labels resolve by opaque reference. | Hand back to the user if the page requires trusted input. [Synthetic events differ from user input](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted). |
| Complete a form | Fill any input type, textarea or contenteditable region, select options, toggle checkboxes and upload files. Verify the displayed value locally. | Some sites reject scripted file or input changes; sign-in happens in the browser. |
| Read content | Return paginated visible text, actionable controls including password and file fields, full text and HTML excerpts, or arbitrary main-world eval results. | The DOM summary approximates [accessible name computation](https://www.w3.org/TR/accname-1.2/). `page.eval` is rejected with `EVAL_BLOCKED` on pages whose CSP forbids eval. |
| Capture a page or region | Capture the visible viewport as chunked JPEG, activating the shared tab if needed. | [Capture targets the active tab in a window](https://developer.chrome.com/docs/extensions/reference/api/tabs#method-captureVisibleTab). No full-page stitching or cropping. |
| Continue in the existing browser | Work in the shared tab across navigation and background activation. | No profile copying or cookie export API; page scripts such as eval can read what the page itself exposes. |

**Scope boundary.** Browser interaction covers ordinary web content and a limited set of tab actions. Browser settings, address bar, native dialogs, extension pages, private windows and desktop controls are outside scope. Keep the bridge independent of pentest tooling. The extension requests `<all_urls>` host permissions to keep injection and capture working after navigation; `page.eval` runs in the main world under the page CSP, and there is no raw debugger, network capture, filesystem or system command tool. [Chrome recommends minimal permissions and strict limits on privileged messages](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure).

**Element lifetime.** Bind opaque references to the document and snapshot; every snapshot clears prior references. Use [document targeting](https://developer.chrome.com/docs/extensions/reference/api/scripting) where available and reinject on navigation completion, invalidating on [document port loss](https://developer.chrome.com/docs/extensions/develop/concepts/messaging). Navigation keeps the tab shared; closing the tab, unsharing or stopping clears the selection. After a control is replaced, require a fresh snapshot. Return `STALE_REF` if the node is gone. Retry observation only. Document shadow-root traversal and the lack of support for closed shadow roots.

## Client contract

Use a constrained [JSON-RPC 2.0](https://www.jsonrpc.org/specification) profile with version negotiation, string request IDs, named parameters and integer error codes. The extension alone starts or stops the server. The API groups reflect §6 of the brief; requests on the shared tab run immediately for the connected session.

| Group | Surface |
| --- | --- |
| Service | `browser.status`, `browser.capabilities` report the shared tab state, supported methods, limits and feature flags. Clients without a valid token or session slot receive an error. |
| Tabs | `tabs.list` returns the shared tab. `tabs.create` opens a background tab; `tabs.close` closes the shared tab. `page.navigate`, `page.back`, `page.forward` and `page.reload` keep the tab shared. |
| Observation | `page.snapshot`, `page.text`, `page.html`, `page.screenshot` and `page.wait` return page content; images transfer in chunks. |
| Interaction | `page.click`, `page.fill`, `page.select`, `page.hover`, `page.key`, `page.scroll`, `page.upload` and `page.eval` execute immediately on the shared page. `page.eval` runs in the main world and is subject to page CSP; trusted input remains unavailable. |

- **Ordering.** Allow one to eight connected sessions (configurable). Each session accepts pipelined requests, queues them in arrival order and answers every unique id; duplicate ids or more than 32 outstanding requests receive `BUSY`, so work is never silently dropped. No request waits for human approval. Give each operation an internal deadline and an explicit cancellation path. Send state changes as notifications without IDs. No mutations by notification. Use numeric errors with a stable reason in `error.data`. Distinguish `UNSUPPORTED`, `TIMEOUT`, `STALE_REF` and `EVAL_BLOCKED`. A timed-out write returns `TIMEOUT`; inspect the page before retrying. Never replay a mutation after a lost response. [JSON-RPC §§4–5](https://www.jsonrpc.org/specification)
- **Framing.** Use newline-delimited UTF-8 JSON for the socket and a separate [MCP stdio adapter](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio). Browser Native Messaging uses native-endian 32-bit lengths. Reserve stdout for protocol messages. Log only diagnostic codes, timing and opaque IDs. [Chrome’s 1 MB limit applies from host to extension](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). Its reverse limit is 64 MiB. [Firefox documents different reverse limits](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging).
- **Large results.** Use a 256 KiB encoded message budget in both directions and cap text results; paginate snapshots. Transfer images in ordered chunks with acknowledgements, a total-size cap and expiry. Stop on cancellation or missing chunks. Avoid persistent artifacts in the first release. **TODO(verify)** Measure memory and latency at the boundary and with a slow reader before fixing the limits.
- **Trust.** A client name or displayed phrase helps identify a pending connection. It cannot prove the integrity of a program running as the same OS user. The connection itself is the authorization for the shared tab: unsharing, disconnecting, closing the tab or stopping the server revokes access. The default token gates TCP for other accounts via the private runtime directory, but same-account processes can read it; do not promise protection against a compromised account or control over what the client sends elsewhere. [Linux peer credentials](https://man7.org/linux/man-pages/man7/unix.7.html) define the OS boundary.

## Delivery sequence

The first release boundary is **P2 for Linux Chrome and Chromium**. Each phase depends on the previous one through P2. P3 and P4 can then proceed independently. Run the [Firefox background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background) experiment early and reuse the [same six workflows](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works) for both releases.

| Phase | Build in this order | Exit evidence |
| --- | --- | --- |
| P0 · Prove the switch | Package a minimal extension and host, register it, add version and status messages, then implement the switch, client registration and `bridge doctor` for local installation and discovery checks. Test the Firefox port with the sidebar closed. No page access yet. | L1–L3 with synthetic messages and the connection part of A1. Record actual browser versions, idle behavior and exit times. |
| P1 · Demonstrate one task | Add tab sharing, an interactive CLI, a sample catalog, snapshot, select, wait and visible result verification. Run the opening demonstration including cancellation. | A1–A2, B1. An outdated reference produces `STALE_REF` and no change. |
| P2 · Complete the page-control workflow | Add tab actions, text entry, click, hover, keys, upload, eval, scroll, bounded screenshots and transfer tests. Package install, update and removal instructions. Publish measured limitations. | All L, A and B checks on both Chrome and Chromium. No unresolved isolation or cleanup failure. |
| P3 · Support multiple clients | Add [MCP stdio tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools), CLI usage guidance and a short skill. Test one CLI harness and one MCP harness, including a visible way to select the client. | X1. **TODO(verify)** Record tested Codex and Pi versions and supported integration modes. |
| P4 · Ship Firefox | Implement the event page, sidebar, host registration and adapter differences. Repeat the fixture suite. Test another Chromium distribution separately before advertising it. | X2. Publish the feature matrix for each tested browser and package. |

**Decision after P2.** Record which ordinary workflows fail because of DOM semantics or synthetic input. If the gaps are material, review the [Chrome debugger permission and detachment behavior](https://developer.chrome.com/docs/extensions/reference/api/debugger) before deciding whether a separate accessibility-focused build is justified. Defer BiDi, other operating systems, downloads and recording until there is a demonstrated user need.

## Release checks

Use a local catalog fixture with duplicate button labels, delayed results, a replaced form, a table and a large image. Record pass, fail or unsupported for each browser and version. These are planned checks against §§5, 7, 8 and 12 of the brief. See the [verification record](verification.md) for executed tests, observed outcomes and coverage limits.

| ID | Exercise and required result |
| --- | --- |
| L1 | Install in a fresh profile. Verify Off, no listener and no running companion. Enable with the keyboard, close the panel and wait past [Chrome’s normal idle window](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle). One host responds. Reopen, stop and verify exit. Enable again, restart the browser while On and verify Off. |
| L2 | Try missing registration, wrong ID, incompatible version and an unavailable runtime directory. Each produces a specific diagnostic and leaves no usable endpoint. Repair and retry without reinstalling the extension. [Host registration requirements](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) |
| L3 | Stop during startup, during an idle pipe read and mid-transfer. No new work is dispatched. Check process exit, socket removal and no TCP listener. Force a host or browser exit separately. Verify immediate loss of access and stale-file cleanup at next start. Run [100 cycles](../test/host.py) with a two-second clean-stop target. |
| A1 | Try another account on the Unix socket, an unauthenticated TCP client, an excess same-account client, a wrong token and a reconnect after Stop. None receives page data or triggers a change. [Peer credential limits](https://man7.org/linux/man-pages/man7/unix.7.html) |
| A2 | Enable two profiles simultaneously. Require explicit selection. Unshare, navigate, switch tabs and stop one profile. Operations stay on the shared tab, never follow a newly active tab and never affect the other profile. [Temporary tab access](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) |
| B1 | Run the catalog demonstration. Check the exact filtered rows and count changes. Replace a control to get `STALE_REF`, click the exact node among duplicate labels and stop during a wait. No wrong or repeated action occurs. |
| B2 | Run all six comparison cases. Test password and file fields, upload, eval, navigation history, background-tab operation and a page whose text asks for extra permissions. Page text is returned as data, not followed as authorization. [Content script guidance](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure) |
| B3 | Test partial reads, invalid lengths, malformed JSON, Unicode at the size limit, lost acknowledgements and a stalled client. Verify bounded memory, responsive Stop, valid result reconstruction and no payloads in logs. [Native framing](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) |
| X1 | Run the same catalog task through CLI and MCP, separately. Verify identical results and error reasons. Client exit releases access. [MCP stdio lifecycle](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio) |
| X2 | Repeat the L, A and B checks in Firefox. Verify off-by-default behavior, sidebar closure and accurate unavailable-feature reports, including [capture permission differences](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/captureVisibleTab). When P3 is available, repeat X1 before advertising each client. |
