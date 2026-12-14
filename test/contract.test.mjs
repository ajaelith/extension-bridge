import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
const output = await build({
  bundle: true,
  entryPoints: ["extension/src/contract.ts"],
  format: "esm",
  write: false,
});
const { valid } = await import(
  "data:text/javascript;base64," +
    Buffer.from(output.outputFiles[0].contents).toString("base64")
);
test("shared RPC cases", async () => {
  for (const [expected, q] of JSON.parse(
    await readFile("test/messages.json", "utf8"),
  ))
    assert.equal(valid(q), expected);
});
test("listener settings", async () => {
  const js = await build({
    bundle: true,
    entryPoints: ["extension/src/settings.ts"],
    format: "esm",
    write: false,
  });
  const { validSettings, defaults } = await import(
    "data:text/javascript;base64," +
      Buffer.from(js.outputFiles[0].contents).toString("base64")
  );
  assert.deepEqual(defaults, { address: "127.0.0.1", port: 0, auth: false });
  for (const address of ["::1", "127.0.0.1", "unix"]) {
    assert(validSettings({ address, port: 65535, auth: true }));
  }
  for (const patch of [
    { address: "0.0.0.0" },
    { address: "::" },
    { auth: 1 },
    { port: -1 },
    { port: 65536 },
    { port: 1.5 },
    { port: "80" },
  ]) {
    assert(!validSettings({ ...defaults, ...patch }));
  }
});
