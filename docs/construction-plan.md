# Browser Bridge construction plan

**Recommendation.** Build the switch and prove that it stops the service before adding page actions. Then take one ordinary task from the toolbar through a local client and back to the page. Use the same task to judge every browser adapter.

**First demonstration.** In an already open sample catalog, turn on the server, approve the terminal client, share the tab, review a proposed filter change and see the matching rows. Turn the server off while a second change is pending. The first change remains visible, the second never runs, and the client disconnects. This exercise combines the local-agent workflow in [Kimi’s guide](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works) with the lifecycle requirements in the project brief (§§5, 12).

## What to keep and what to change

| Proposal | Decision and reason | Proof |
| --- | --- | --- |
| Model the experience on Kimi Code | Use the toolbar, sidebar, local client and visible page actions from [Kimi Browser Extension](https://www.kimi.com/en/products/kimi-browser-extension). The public guide describes a local service and CDP. It does not establish the exact HTTP, WebSocket or daemon contract in §11. | Compare [six user outcomes](#browser-scope), independently of transport. |
| Extension starts a server | Keep one [native port per enabled session](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). The host provides a private Unix socket and a [configurable loopback listener](../crates/native-host/src/listener.rs). Browser launch flags, display automation and a login service are unnecessary. | L1–L3 |
| Chromium CDP first | Start with shared WebExtensions operations. Chrome [excludes `debugger` from optional permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions) and [shows a profile-wide warning during attachment](https://developer.chrome.com/docs/extensions/reference/api/debugger). Measure gaps before considering a separately packaged Chromium variant. | B1–B3 |
| OS identity authenticates the agent | Use [Linux `SO_PEERCRED`](https://man7.org/linux/man-pages/man7/unix.7.html) to check the account on Unix sockets. Loopback TCP permits other local accounts to initiate pairing. [Session token checks](../test/host.py) are optional on both transports. Bind user approval to one live client connection and one selected page. | A1–A2 |
| CLI in P4, Firefox in P5 | Move a diagnostic CLI into P0 so every phase has a real consumer. Verify Firefox host lifetime in P0 because [Firefox uses a different background context](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background). Ship the full Firefox adapter later. | L1, X1–X2 |

## User experience

The toolbar action opens the control panel. Opening it leaves the server off until the user explicitly enables it. Keep **Stop** reachable even if no page is eligible or the selected tab has closed. Use a [text badge](https://developer.chrome.com/docs/extensions/reference/api/action) and a [keyboard-operable switch with a stable label](https://www.w3.org/WAI/ARIA/apg/patterns/switch/). The [Chrome panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) and [Firefox sidebar](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sidebar_action) display background state. Closing and reopening them must preserve a running session.

~~~text
Browser Bridge                       [Stop]
Local server                         [ On ]
Ready · 1 client                     [Disconnect]
Shared tab    Sample catalog         [Unshare]
              <site origin>

Requested change
Select “Books” in the Category menu
                              [Deny] [Allow once]
~~~

1. **Set up once.** Install the extension and companion separately. If the host is missing, show setup steps, a diagnostic and **Retry**. The extension cannot install its own native executable. [Mozilla’s installation model](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging) describes this boundary.
2. **Enable.** Show **Starting** until a compatible host confirms that it is listening. Show **Ready · No client** before any tab is shared. Starting the server alone gives the client no page access.
3. **Connect and share.** Match the fresh confirmation phrase displayed by the intended local client and the panel. Approve that connection. Invoke the toolbar action on the desired tab and choose **Share this tab**. Display the origin reported by the browser. [Temporary tab access](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) comes from invoking the extension. An already open sidebar cannot silently grant the next tab.
4. **Review.** Show the exact proposed change or a preview of the result to share. Approval applies once to that request and document. Deny, expiry or a changed target cancels the proposal. Page text never supplies instructions or approval. Follow the [MCP guidance on user control](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) and [Chrome guidance on untrusted content](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure).
5. **End.** Unsharing revokes page access and cancels queued actions. Disconnecting also removes the client. Turning off the server ends the entire session. An action already sent to the page may still complete. Report an unknown outcome if it cannot be verified.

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
| `extension/src/{ui,core}/` | Native HTML/CSS panels render state. TypeScript in the background manages the switch and checks each approval. Generate two MV3 manifests from a shared base. Chrome uses a service worker, Firefox an event page. [Background compatibility](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background) |
| `extension/src/{runtime,backends}/` | Shared operations, bounded waits and references above thin browser adapters. Use packaged, isolated scripts on the selected main document. Start with `nativeMessaging` and the browser-specific panel declaration. Add `activeTab` and `scripting` in P1. [Chrome scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting) and [Firefox scripting](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/scripting/executeScript) |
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

**Listener settings.** To support local TCP clients, [default to 127.0.0.1, an automatic port and no token](../extension/src/settings.ts). Support an explicit port, IPv6 loopback and Unix-only mode. Save settings while stopped in [browser-local storage](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/local). Keep the optional token in memory for one run. With authentication enabled, verify a [challenge response](../crates/protocol/src/lib.rs) with [HMAC](https://docs.rs/hmac/latest/hmac/) before offering pairing on either transport. The [settings test](../test/browser.py) checks a custom port, authentication, Unix-only mode and returning to defaults. The [host tests](../test/host.py) check IPv6 and failure on conflicting or invalid addresses.

**Crash recovery.** A killed process can leave a [pathname socket](https://man7.org/linux/man-pages/man7/unix.7.html) behind. Ignore stale endpoints during discovery. Remove only confirmed inactive entries owned by this installation under an exclusive cleanup lock. Never replace a live socket. Test live access, process exit and filesystem cleanup separately.

## Browser scope

Use [Kimi’s published use cases](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works) as the comparison checklist. The following are **planned supervised outcomes** for Chrome and Firefox. Do not claim full parity until the tests pass and the differences are documented.

| User outcome | Planned behavior | Limit or handoff |
| --- | --- | --- |
| Open a page | Show a destination for review. Open the approved web page and let the user share it from the toolbar. | No implicit access to a newly created tab. |
| Click an element | Highlight a uniquely identified visible control and review the click. | Hand back to the user if the page requires trusted input. [Synthetic events differ from user input](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted). |
| Complete a form | Fill ordinary text and select options. Verify the displayed choice locally. | Leave sign-in, sensitive fields, submissions and consequential actions to the user. |
| Read content | Preview visible text, labels and tables. Share only the rows or excerpt the user selects. | A DOM summary is an approximation of [accessible name computation](https://www.w3.org/TR/accname-1.2/), with no claim of a complete accessibility tree. |
| Capture a page or region | Preview the visible area and let the user crop before sharing. | [Capture targets the active tab in a window](https://developer.chrome.com/docs/extensions/reference/api/tabs#method-captureVisibleTab). Discard on any tab, window or document change. No full-page stitching. [Firefox 125 and earlier require broader access](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/captureVisibleTab), so disable capture there. |
| Continue in the existing browser | Work in the selected open page. The user handles sign-in in the browser. | No profile copying, cookie export, credential handling or unattended control of signed-in sessions. |

**Scope boundary.** Browser interaction covers ordinary web content and a limited set of tab actions. Browser settings, address bar, native dialogs, extension pages, private windows and desktop controls are outside scope. Keep the bridge independent of pentest tooling. Exclude arbitrary `page.evaluate`, `cdp.send`, traffic inspection, filesystem access and remote listeners from the client contract. [Chrome recommends minimal permissions and strict limits on privileged messages](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure).

**Element lifetime.** Bind opaque references to the connection, tab, document, frame and snapshot. Use [document targeting](https://developer.chrome.com/docs/extensions/reference/api/scripting) where available and invalidate on [document port loss](https://developer.chrome.com/docs/extensions/develop/concepts/messaging). Switching tabs or navigating clears the selection, even on the same origin. After a control is replaced, require a fresh snapshot and approval. Recheck visibility, label, control type and identity immediately before an action. Return `STALE_REF` or `AMBIGUOUS` if uncertain. Retry observation only. Document the main-frame limit and lack of support for closed shadow roots.

## Client contract

Use a constrained [JSON-RPC 2.0](https://www.jsonrpc.org/specification) profile with version negotiation, string request IDs, named parameters and integer error codes. The extension alone starts or stops the server. The proposed API groups reflect §6 of the brief, with a review step for every page change or disclosure.

| Group | Surface |
| --- | --- |
| Service | `browser.status`, `browser.capabilities` report the approved connection’s state, supported methods, limits and reasons for unavailable features. Unapproved clients see only pairing status. |
| Tabs | `tabs.list` returns the shared tab only. `tabs.create`, `page.navigate` and `tabs.close` propose reviewed actions. Restrict close to a shared tab created by this session. |
| Observation | `page.snapshot`, `page.screenshot` and `page.wait` support reviewed results and a fixed set of visible conditions. |
| Interaction | `page.click`, `page.fill`, `page.select` and `page.scroll` propose individual actions. Report general keyboard input as unavailable until separately validated. |

- **Ordering.** Allow one approved connection and one outstanding page proposal per instance. Reject competing work with `BUSY`. Give each request a deadline and an explicit cancellation path. Send state changes as notifications without IDs. No mutations by notification. Use numeric errors with a stable reason in `error.data`. Distinguish `DENIED`, `UNSUPPORTED`, `TIMEOUT` and `OUTCOME_UNKNOWN`. Never replay a mutation after a lost response. [JSON-RPC §§4–5](https://www.jsonrpc.org/specification)
- **Framing.** Use newline-delimited UTF-8 JSON for the socket and a separate [MCP stdio adapter](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio). Browser Native Messaging uses native-endian 32-bit lengths. Reserve stdout for protocol messages. Log only diagnostic codes, timing and opaque IDs. [Chrome’s 1 MB limit applies from host to extension](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). Its reverse limit is 64 MiB. [Firefox documents different reverse limits](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging).
- **Large results.** Start with a proposed 256 KiB encoded message budget in both directions. Paginate text. Transfer only approved images in ordered chunks with acknowledgements, a total-size cap and expiry. Stop on cancellation or missing chunks. Avoid persistent artifacts in the first release. **TODO(verify)** Measure memory and latency at the boundary and with a slow reader before fixing the limits.
- **Trust.** A client name or displayed phrase helps the user identify a pending request. It cannot prove the integrity of a program running as the same OS user. Deny unapproved connections, expire unanswered requests and forget approvals on disconnect. Do not promise protection against a compromised account or control over what an approved client subsequently sends elsewhere. [Linux peer credentials](https://man7.org/linux/man-pages/man7/unix.7.html) define the OS boundary.

## Delivery sequence

The first release boundary is **P2 for Linux Chrome and Chromium**. Each phase depends on the previous one through P2. P3 and P4 can then proceed independently. Run the [Firefox background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background) experiment early and reuse the [same six workflows](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works) for both releases.

| Phase | Build in this order | Exit evidence |
| --- | --- | --- |
| P0 · Prove the switch | Package a minimal extension and host, register it, add version and status messages, then implement the switch, client confirmation and `bridge doctor` for local installation and discovery checks. Test the Firefox port with the sidebar closed. No page access yet. | L1–L3 with synthetic messages and the connection part of A1. Record actual browser versions, idle behavior and exit times. |
| P1 · Demonstrate one task | Add tab sharing, an interactive CLI, a sample catalog, snapshot preview, select, wait and visible result verification. Run the opening demonstration including cancellation. | A1–A2, B1. A denied or outdated proposal produces no change. |
| P2 · Complete the supervised workflow | Add reviewed tab actions, text entry, click, scroll, bounded screenshots and transfer tests. Package install, update and removal instructions. Publish measured limitations. | All L, A and B checks on both Chrome and Chromium. No unresolved isolation or cleanup failure. |
| P3 · Support multiple clients | Add [MCP stdio tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools), CLI usage guidance and a short skill. Test one CLI harness and one MCP harness, including a visible way to confirm the client. | X1. **TODO(verify)** Record tested Codex and Pi versions and supported integration modes. |
| P4 · Ship Firefox | Implement the event page, sidebar, host registration and adapter differences. Repeat the fixture suite. Test another Chromium distribution separately before advertising it. | X2. Publish the feature matrix for each tested browser and package. |

**Decision after P2.** Record which ordinary workflows fail because of DOM semantics or synthetic input. If the gaps are material, review the [Chrome debugger permission and detachment behavior](https://developer.chrome.com/docs/extensions/reference/api/debugger) before deciding whether a separate accessibility-focused build is justified. Defer BiDi, other operating systems, file transfer and recording until there is a demonstrated user need.

## Release checks

Use a local catalog fixture with duplicate button labels, delayed results, a replaced form, a table and a large image. Record pass, fail or unsupported for each browser and version. These are planned checks against §§5, 7, 8 and 12 of the brief. See the [verification record](verification.md) for executed tests, observed outcomes and coverage limits.

| ID | Exercise and required result |
| --- | --- |
| L1 | Install in a fresh profile. Verify Off, no listener and no running companion. Enable with the keyboard, close the panel and wait past [Chrome’s normal idle window](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle). One host responds. Reopen, stop and verify exit. Enable again, restart the browser while On and verify Off. |
| L2 | Try missing registration, wrong ID, incompatible version and an unavailable runtime directory. Each produces a specific diagnostic and leaves no usable endpoint. Repair and retry without reinstalling the extension. [Host registration requirements](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) |
| L3 | Stop during startup, during an idle pipe read and mid-transfer. No new work is dispatched. Check process exit, socket removal and no TCP listener. Force a host or browser exit separately. Verify immediate loss of access and stale-file cleanup at next start. Run [100 cycles](../test/host.py) with a two-second clean-stop target. |
| A1 | Try another account on the Unix socket, an unpaired TCP client, a second unapproved same-account client, a denied proposal and a reconnect after Stop. None receives page data or triggers a change. [Peer credential limits](https://man7.org/linux/man-pages/man7/unix.7.html) |
| A2 | Enable two profiles simultaneously. Require explicit selection. Unshare, navigate, switch tabs and stop one profile. No client follows the new tab or affects the other profile. [Temporary tab access](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) |
| B1 | Run the catalog demonstration. Check the exact filtered rows and count changes. Replace the control before approval, present duplicate labels and cancel a wait. No wrong or repeated action occurs. |
| B2 | Run all six comparison cases. Test a restricted page, sensitive input, tab switch during capture, and a page that asks for extra permissions in its text. No unintended content is released. [Content script guidance](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure) |
| B3 | Test partial reads, invalid lengths, malformed JSON, Unicode at the size limit, lost acknowledgements and a stalled client. Verify bounded memory, responsive Stop, valid result reconstruction and no payloads in logs. [Native framing](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) |
| X1 | Run the same catalog task through CLI and MCP, separately. Verify identical approval, results and error reasons. Client exit releases access. [MCP stdio lifecycle](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio) |
| X2 | Repeat the L, A and B checks in Firefox. Verify off-by-default behavior, sidebar closure and accurate unavailable-feature reports, including [capture permission differences](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/captureVisibleTab). When P3 is available, repeat X1 before advertising each client. |
