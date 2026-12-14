# Browser Bridge

Review a local client's requests in the browser sidebar. The **Local server** switch starts a companion process for this browser session. Use **Unshare** to withdraw the tab or switch off to disconnect the client and stop the host.

The Linux build includes a Manifest V3 extension for Chrome, Chromium and Firefox, a Rust native host, an interactive CLI and a stdio MCP server. The interaction model follows [Kimi’s browser workflows](https://www.kimi.com/en/help/kimi-browser-extension/kimi-browser-extension-how-it-works). This is a supervised development build. See the [verification notes](docs/verification.md) and [construction plan](docs/construction-plan.md).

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
3. Open the desired web page. Click **Browser Bridge** in the extensions menu or use **Ctrl+Shift+7**. Turn on **Local server**. Compare the instance label with the output of `target/release/bridge doctor`. If using a custom browser config directory, check that the browser reads the manifest location printed by the utility.
4. Start one local client. Match its code to the panel, choose **Connect**, then **Share this tab**. Review each request. For a snapshot, check only the controls and text you want returned. For an image, drag a crop in the preview or approve the full visible image. The client can pass data to other services, including a model provider.
5. To update, switch off, replace or rebuild in place, check the registration and reload the extension. To uninstall, switch off, remove the extension in the browser and run `node scripts/register.mjs remove` with the same browser names before deleting the installation. A conflicting registration from another directory is left untouched.

## Listener settings

Open **Listener settings** in the top right while the server is off. Choose **Save changes**, then turn on **Local server**. The [defaults](extension/src/settings.ts) start a TCP listener on **127.0.0.1**, choose a free port and leave token authentication off. The switch stays off after browser restart.

- Choose IPv4, IPv6 (`::1`) or **Unix socket only**. Use port `0` for automatic allocation or specify a fixed port from 1 to 65535. The panel shows the active endpoint. Run `target/release/bridge doctor` to see each instance and its address. A null address means TCP is off.
- With **Require a session token** enabled, choose **View token** after starting and supply the value as `BRIDGE_TOKEN` in the local client process environment. This applies to both transports. The [background script](extension/src/background.ts) saves the preferences in the browser and generates a fresh token on each start. Keep the token out of prompts, shell history and permanent configuration.
- **Pairing and review are always required.** Without a token, other programs on this computer, including those running under other accounts, can request TCP pairing. Only approve a code shown by the client you launched. On shared computers, consider Unix socket only and token authentication. The [listener](crates/native-host/src/listener.rs) accepts loopback addresses only.

## Local clients

Run `target/release/bridge session` and leave it open. If multiple instances are running, append the chosen instance label. After pairing, enter one JSON request per line. Wait for a response before sending the next. The [method definitions](protocol/methods.json) and [client skill](skills/browser-bridge/SKILL.md) describe supported requests.

The [CLI and MCP clients](crates/client/src/lib.rs) use the private Unix socket by default. For TCP, set `BRIDGE_ADDR` to the address shown in the panel, including the port, and omit the instance label. For example, if the panel shows `127.0.0.1:18080`, run `BRIDGE_ADDR=127.0.0.1:18080 target/release/bridge session`. The transport uses newline-delimited JSON-RPC with a connection handshake. HTTP and WebSocket clients are unsupported.

```json
{"jsonrpc":"2.0","id":"1","method":"browser.status","params":{}}
{"jsonrpc":"2.0","id":"2","method":"page.snapshot","params":{}}
```

For an MCP client, register the absolute path to `target/release/bridge-mcp` as a stdio server. The following commands are alternatives. Each changes that client's persistent configuration.

```sh
pi mcp add browser --exposure direct -- "$PWD/target/release/bridge-mcp"
codex mcp add browser-bridge -- "$PWD/target/release/bridge-mcp"
```

Have the client call `bridge_connect` and show you the phrase. After sharing the page, ask it to request a snapshot and propose one change. MCP uses underscores in place of dots in the method names. Switching tabs or navigating requires sharing again. See the [MCP adapter](crates/mcp/src/main.rs).

## Scope and limits

The [page adapter](extension/src/page.ts) supports visible main-document controls, text, table rows, scrolling and a bounded text wait. It uses synthetic input. Some pages require direct human interaction. There is no unrestricted JavaScript, raw debugger, network capture, file access or system command tool. Leave sign-in and sensitive actions to the person at the browser. Field filtering is heuristic. Always review the preview, especially screenshots.

In the [screenshot preview](extension/src/panel.ts), drag to crop or focus the image and use **+** and **−** to resize, arrow keys to move and **Esc** to reset. Check the dimensions before approving.

The [host](crates/native-host/src/main.rs) always requires a private runtime directory under `XDG_RUNTIME_DIR`. Closing the sidebar leaves the server running. Stop cancels pending requests and cannot undo an action already sent. If the outcome is uncertain, inspect the page before doing anything else.
