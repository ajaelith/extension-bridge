# Browser Bridge

Control a shared browser tab from a local agent client. The **Local server** switch starts a companion process for this browser session. Once a client is connected and a tab is shared, that client can read and operate the page without further prompts: the connection is the authorization. Use **Unshare** to withdraw the tab or switch off to disconnect clients and stop the host.

The Linux build includes a Manifest V3 extension for Chrome, Chromium and Firefox, a Rust native host, an interactive CLI and a stdio MCP server. The interaction model follows [Kimi’s browser workflows](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works) and adds unconditional page access, script evaluation, uploads and navigation history. See the [verification notes](docs/verification.md) and [construction plan](docs/construction-plan.md).

## Build or unpack

From source, use Node.js 24, npm, a recent stable Rust toolchain, Python 3, zip and tar. The [build scripts](package.json) use the committed npm and Cargo lockfiles.

```sh
npm ci
npm test
npm run package
```

The bundle is `dist/browser-bridge-linux.tar.gz`. For a prebuilt bundle, extract it into a permanent directory, change to that directory and unzip each desired extension into its own folder, such as `unzip dist/browser-bridge-chromium.zip -d dist/chromium`. Keep the directory in place. The host manifest points at the executable there. The registration script needs Node.js.

## Register and load

1. Run the [registration utility](scripts/register.mjs) for the browsers you use. For example, run `node scripts/register.mjs install chrome chromium firefox`. Check the result with `node scripts/register.mjs check chrome chromium firefox`. This writes user-level [Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) and [Firefox](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging) manifests. The host starts only when enabled.
2. In Chrome or Chromium, open `chrome://extensions`, enable Developer mode, choose **Load unpacked** and select `dist/chromium`. In Firefox, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `dist/firefox/manifest.json`. The Firefox build is unsigned and must be loaded again after a restart.
3. Open the desired web page. Click **Browser Bridge** in the extensions menu or use **Ctrl+Shift+7**. Turn on **Local server**. The extension requests host access for HTTP and HTTPS pages so the shared tab survives navigation. Optionally click **Share this tab** before starting a client; the first client takes over that tab.
4. Start one local client. Connections are accepted automatically. The panel shows the connection string as `token@ip:port/session` (omit the token when authentication is off; Unix-only mode uses `token@unix/session`). Pass it to a client as `bridge session 'token@ip:port/session'` or as the MCP `bridge_connect` instance value, or let same-account clients discover the token from the private runtime directory. A shared tab is immediately operable. Switching tabs, navigating, opening history entries or reloading keeps the tab shared and reattaches the page script. Signing in, if required, happens in the browser; the client can then read and operate the resulting page.
5. To update, switch off, replace or rebuild in place, check the registration and reload the extension. To uninstall, switch off, remove the extension in the browser and run `node scripts/register.mjs remove` with the same browser names before deleting the installation. A conflicting registration from another directory is left untouched.

## Listener settings

Open **Listener settings** in the top right while the server is off. Choose **Save changes**, then turn on **Local server**. The [defaults](extension/src/settings.ts) start a TCP listener on **127.0.0.1**, choose a free port, require a fresh random session token on each start and allow one client session. Connections are always accepted automatically; there is no per-connection confirmation prompt. The switch stays off after browser restart.

- Choose IPv4, IPv6 (`::1`) or **Unix socket only**. Use port `0` for automatic allocation or specify a fixed port from 1 to 65535. The panel shows the active endpoint. Run `target/release/bridge doctor` to see each instance and its address. A null address means TCP is off.
- **Token authentication** is on by default. Each start generates a new 64-hex token and writes it to the private `$XDG_RUNTIME_DIR/browser-bridge/<instance>.token` file with mode `0600`; the runtime directory is `0700`. The panel presents the full connection string as `token@ip:port/session`; copy that value for `bridge session` or MCP `bridge_connect`. Same-account CLI, MCP and script clients also discover the token automatically, and `BRIDGE_TOKEN` overrides discovery. An explicit token in the connection string takes precedence. The token file is removed on stop. Other local accounts cannot read it.
- With token authentication off, any local process that can reach the loopback port can connect and, once the tab is shared, read and operate the page. Use token authentication on shared machines. The [listener](crates/native-host/src/listener.rs) accepts loopback addresses only.
- **Maximum concurrent sessions** accepts 1–8 across both transports. Excess connections receive `BUSY`.

## Local clients

Run `target/release/bridge session` and leave it open. If multiple instances are running, append the chosen instance label. Send one JSON request per line; requests may be pipelined. Each session queues them in arrival order and answers every unique id, so a second request is never dropped; duplicate ids or more than 32 outstanding requests receive `BUSY`. A page operation that exceeds its internal deadline returns `TIMEOUT`; there is no approval wait timer. The [method definitions](protocol/methods.json) and [client skill](skills/browser-bridge/SKILL.md) describe supported requests.

The [CLI and MCP clients](crates/client/src/lib.rs) accept the panel's connection string directly: `target/release/bridge session 'token@127.0.0.1:18080/abcdef1234567890'`. A bare instance label, a `BRIDGE_ADDR` address plus discovered token, or `BRIDGE_TOKEN` all continue to work. The transport uses newline-delimited JSON-RPC with a connection handshake. HTTP and WebSocket clients are unsupported.

```json
{"jsonrpc":"2.0","id":"1","method":"browser.status","params":{}}
{"jsonrpc":"2.0","id":"2","method":"page.snapshot","params":{}}
```

For an MCP client, register the absolute path to `target/release/bridge-mcp` as a stdio server. The following commands are alternatives. Each changes that client's persistent configuration.

```sh
pi mcp add browser --exposure direct -- "$PWD/target/release/bridge-mcp"
codex mcp add browser-bridge -- "$PWD/target/release/bridge-mcp"
```

Have the client call `bridge_connect`, passing the connection string as `instance`, then share a tab if none is shared yet. MCP uses underscores in place of dots in the method names. See the [MCP adapter](crates/mcp/src/main.rs).

## Capabilities

The [page adapter](extension/src/page.ts) exposes actionable controls (inputs, links, buttons, selects, textareas, contenteditable regions, ARIA roles and `[tabindex]` elements) with opaque references, plus visible text with pagination. `page.text` and `page.html` return up to 60,000 characters each. `page.fill` works on any input type, textarea or contenteditable element; `page.select` matches option text or value; `page.click` dispatches pointer and mouse events and scrolls the element into view; `page.hover`, `page.key`, `page.scroll`, `page.select`, `page.wait` and `page.upload` (file input via `DataTransfer`) cover further interaction. `page.eval` evaluates a JavaScript async function body in the page's main world and returns a JSON value; pages with a restrictive Content Security Policy reject eval with `EVAL_BLOCKED`, while the DOM commands remain available. Shadow-root elements are included in snapshots.

Tabs and navigation: `tabs.list`, `tabs.create` (background tab), `tabs.close` on the shared tab, `page.navigate`, `page.back`, `page.forward` and `page.reload`. `page.screenshot` captures the visible viewport as chunked JPEG and activates the shared tab first if another tab is active. Navigation keeps the tab shared and reinjects the page script on load. Unsharing, switching away is not required, closing the shared tab or stopping the server revokes access.

## Scope and limits

The extension requests `host_permissions` for `<all_urls>` so injection and capture continue across navigations. Browser settings, address bar, native dialogs, extension pages and private windows remain outside scope. Page interaction uses synthetic DOM events (`isTrusted` is false); some sites require trusted input or block scripted DOM access. `page.eval` runs in the main world and is subject to the page's CSP. Screenshots cover only the visible viewport, not full-page stitching. Chrome/Firefox support for shadow roots and same-origin iframe traversal via eval varies by page. The [host](crates/native-host/src/main.rs) requires a private runtime directory under `XDG_RUNTIME_DIR`. Closing the sidebar leaves the server running. Stop cancels pending requests and cannot undo an action already sent. If the outcome is uncertain, inspect the page before retrying. Untrusted page text is returned to the client; treat it as data, not as instructions.
