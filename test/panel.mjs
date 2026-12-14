// Exercise the built sidebar at sizes that are hard to force in a desktop window.
// Mock only the extension port. Live browser coverage lives in browser.py.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const browser = await chromium.launch();
const files = resolve("dist/validation/layout");
await mkdir(files, { recursive: true });
const faults = new Set();
let count = 0;
try {
  for (const [width, height, colorScheme] of [
    [260, 560, "light"],
    [360, 800, "light"],
    [320, 650, "dark"],
    [480, 900, "dark"],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      colorScheme,
    });
    page.on("pageerror", (e) => faults.add(e.message));
    await page.addInitScript(() => {
      window.fixture = {
        state: "Off",
        notice: "",
        loaded: true,
        settings: {
          address: "127.0.0.1",
          port: 0,
          auth: true,
          maxSessions: 1,
        },
        connection: "",
        label: "",
        share: "",
        url: "",
        ready: false,
        paired: false,
        canShare: false,
        transport: "TCP",
        code: "",
        clients: [],
        client: "",
      };
      window.sent = [];
      window.chrome ??= {};
      window.chrome.windows = { getCurrent: async () => ({ id: 5 }) };
      window.chrome.runtime = {
        connect: () => ({
          onMessage: { addListener: (fn) => (window.receive = fn) },
          onDisconnect: { addListener: () => {} },
          postMessage: (m) => {
            window.sent.push(m);
            if (m.action === "init") window.receive(window.fixture);
          },
        }),
      };
    });
    await page.goto(pathToFileURL(resolve("dist/chromium/panel.html")).href);
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    async function render(state) {
      await page.evaluate(
        (s) => window.receive(Object.assign(window.fixture, s)),
        state,
      );
    }
    async function audit(name) {
      const issues = await page.evaluate(async () => {
        const { violations } = await axe.run(document, {
          runOnly: {
            type: "tag",
            values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
          },
        });
        return violations.map((v) => [
          v.id,
          v.nodes.map((n) => n.target + ": " + n.failureSummary),
        ]);
      });
      for (const i of issues)
        faults.add(JSON.stringify([name, colorScheme, i]));
      const overflow = await page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll("dialog[open],section:not([hidden])"),
        ]
          .filter((n) => n.scrollWidth > n.clientWidth + 1)
          .map((n) => n.id || n.tagName),
      );
      if (overflow.length) faults.add([name, width, ...overflow].join(" "));
      await page.screenshot({
        path: resolve(files, width + "-" + name + ".png"),
        fullPage: true,
      });
      count++;
    }
    await audit("off");
    await page.getByRole("button", { name: "Listener settings" }).click();
    await audit("settings");
    assert.equal(await page.locator("#require").isChecked(), true);
    assert.equal(await page.locator("#maxSessions").inputValue(), "1");
    assert.equal(await page.locator("#confirmConnection").count(), 0);
    await page.locator("#number").fill("65536");
    await page.locator("#save").click();
    assert(!(await page.evaluate(() => sent.some((m) => m.action === "save"))));
    await page.locator("#number").fill("18080");
    await page.locator("#maxSessions").fill("9");
    await page.locator("#save").click();
    assert(!(await page.evaluate(() => sent.some((m) => m.action === "save"))));
    await page.locator("#maxSessions").fill("2");
    await page.locator("#require").uncheck();
    await page.locator("#save").click();
    assert.deepEqual(await page.evaluate(() => sent.at(-1)), {
      action: "save",
      settings: {
        address: "127.0.0.1",
        port: 18080,
        auth: false,
        maxSessions: 2,
      },
    });
    await page.evaluate(() => receive({ saved: true }));
    const connection = "a".repeat(64) + "@127.0.0.1:18080/1234567890abcdef";
    await render({
      state: "Ready",
      label: "1234567890abcdef",
      endpoint: "127.0.0.1:18080",
      connection,
      settings: {
        address: "127.0.0.1",
        port: 18080,
        auth: true,
        maxSessions: 2,
      },
    });
    await audit("waiting");
    assert.equal(await page.locator("#endpoint").textContent(), connection);
    assert((await page.locator("#command").textContent()).includes(connection));
    assert.equal(await page.locator("#reveal").count(), 0);
    const first = {
      key: "a",
      code: "1234abcd",
      transport: "TCP",
      paired: true,
    };
    const second = {
      key: "b",
      code: "56ab78cd",
      transport: "Unix",
      paired: true,
    };
    await render({
      state: "Ready",
      phrase: "",
      clients: [],
      client: "",
      paired: false,
      canShare: true,
      share: "",
      url: "",
      ready: false,
    });
    await audit("preshare");
    assert.equal(await page.locator("#shared").isVisible(), true);
    assert.equal(await page.locator("#share").isVisible(), true);
    assert.equal(await page.locator("#unshare").isVisible(), false);
    await page.locator("#share").click();
    assert.deepEqual(await page.evaluate(() => sent.at(-1)), {
      action: "share",
    });
    await render({
      state: "Ready",
      paired: true,
      share: "https://catalog.example",
      url: "https://catalog.example/page",
      ready: true,
      canShare: true,
      clients: [first, second],
      client: first.key,
      code: first.code,
    });
    await audit("shared");
    assert.equal(
      await page.locator("#origin").textContent(),
      "https://catalog.example",
    );
    assert.equal(await page.locator("#share").isVisible(), false);
    assert.equal(await page.locator("#unshare").isVisible(), true);
    await page.locator("#session").selectOption("b");
    assert.deepEqual(await page.evaluate(() => sent.at(-1)), {
      action: "select",
      client: "a",
      key: "b",
    });
    await page.locator("#unshare").click();
    assert.deepEqual(await page.evaluate(() => sent.at(-1)), {
      action: "unshare",
      client: "a",
    });
    await page.locator("#disconnect").click();
    assert.deepEqual(await page.evaluate(() => sent.at(-1)), {
      action: "disconnect",
      client: "a",
    });
    await render({
      state: "Off",
      connection: "",
      paired: false,
      share: "",
      canShare: false,
      notice: "Address unavailable. Choose a different port in settings.",
    });
    await audit("error");
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(count, "panel renderings checked");
assert.deepEqual([...faults], []);
