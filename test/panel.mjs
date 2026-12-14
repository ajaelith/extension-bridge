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
        phrase: "",
        loaded: true,
        settings: { address: "127.0.0.1", port: 0, auth: false },
        sessionToken: "",
        label: "",
        share: "",
        transport: "TCP",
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
    await page.locator("#number").fill("65536");
    await page.locator("#save").click();
    assert(!(await page.evaluate(() => sent.some((m) => m.action === "save"))));
    await page.locator("#number").fill("18080");
    await page.locator("#require").check();
    await page.locator("#save").click();
    assert.deepEqual(await page.evaluate(() => sent.at(-1)), {
      action: "save",
      settings: { address: "127.0.0.1", port: 18080, auth: true },
    });
    await page.evaluate(() => receive({ saved: true }));
    await render({
      state: "Ready",
      label: "1234567890abcdef",
      endpoint: "127.0.0.1:18080",
      settings: { address: "127.0.0.1", port: 18080, auth: true },
      sessionToken: "a".repeat(64),
    });
    await audit("waiting");
    await page.locator("#reveal").click();
    assert.equal((await page.locator("#value").inputValue()).length, 64);
    await page.locator("#hide").click();
    await page.waitForFunction(
      () => document.querySelector("#value").value === "",
    );
    await render({ phrase: "1234abcd" });
    await audit("pair");
    await render({
      paired: true,
      phrase: "",
      share: "https://catalog.example",
      request: {
        token: "one",
        method: "page.snapshot",
        params: {},
        info: {
          controls: [{ kind: "button", label: "Select" }],
          lines: ["White space", "<strong>Plain text</strong>"],
        },
      },
    });
    await audit("share");
    assert.equal(await page.locator("#preview strong").count(), 0);
    await page.locator("input.lines").last().check();
    await page.locator("#allow").click();
    assert.deepEqual(await page.evaluate(() => sent.at(-1).lines), [1]);
    await render({
      request: {
        token: "two",
        method: "page.select",
        params: { value: "Books" },
        info: { label: "Category" },
      },
    });
    await audit("review");
    const image = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 160;
      c.getContext("2d").fillRect(0, 0, 320, 160);
      return c.toDataURL("image/jpeg");
    });
    await render({
      request: { token: "three", method: "page.screenshot", params: {}, image },
    });
    await page.locator("canvas").waitFor();
    await page.waitForFunction(
      () => !document.querySelector("#allow").disabled,
    );
    await audit("crop");
    assert(
      await page
        .locator("#allow")
        .evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight + 1),
      "Approval must be visible after the screenshot finishes loading",
    );
    assert(
      await page
        .locator("#preview")
        .evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      "Keep the entire crop and its instructions in a single scroll area",
    );
    const area = page.locator("canvas");
    await area.press("=");
    assert.equal(await page.locator("output").textContent(), "272 × 136 px");
    await area.press("ArrowRight");
    await area.press("Escape");
    assert.equal(await page.locator("output").textContent(), "320 × 160 px");
    await area.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const r = await area.boundingBox();
    await page.mouse.move(r.x + r.width / 2 - 40, r.y + r.height / 2 - 20);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2 + 40, r.y + r.height / 2 + 20);
    await page.mouse.up();
    await page.locator("#allow").click();
    const dims = await page.evaluate(async () => {
      const crop = new Image();
      crop.src = sent.at(-1).image;
      await crop.decode();
      return [crop.width, crop.height];
    });
    assert(dims[0] > 0 && dims[0] < 320 && dims[1] > 0 && dims[1] < 160);

    await render({
      state: "Off",
      sessionToken: "",
      paired: false,
      request: null,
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
