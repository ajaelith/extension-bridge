import { mkdir, readFile, unlink, writeFile, access } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { host, id, firefoxId } from "./config.mjs";
const [action, ...targets] = process.argv.slice(2);
const home = process.env.HOME;
const config = process.env.XDG_CONFIG_HOME || resolve(home, ".config");
const roots = {
  chrome: resolve(config, "google-chrome/NativeMessagingHosts"),
  chromium: resolve(config, "chromium/NativeMessagingHosts"),
  firefox: resolve(home, ".mozilla/native-messaging-hosts"),
  "chrome-test": resolve(
    config,
    "google-chrome-for-testing/NativeMessagingHosts",
  ),
};
if (!targets.length || !["install", "remove", "check"].includes(action))
  throw Error(
    "Use install, check or remove followed by chrome, chromium or firefox",
  );
const path = fileURLToPath(
  new URL("../target/release/bridge-native-host", import.meta.url),
);
for (const t of targets) {
  if (!Object.hasOwn(roots, t)) throw Error("Unknown browser");
  const file = resolve(roots[t], host + ".json");
  const spec = {
    name: host,
    description: "Browser Bridge",
    path,
    type: "stdio",
    ...(t === "firefox"
      ? { allowed_extensions: [firefoxId] }
      : { allowed_origins: ["chrome-extension://" + id + "/"] }),
  };
  const content = JSON.stringify(spec, null, 2) + "\n";
  const old = await readFile(file, "utf8").catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (old !== undefined && old !== content)
    throw Error("Different registration already exists " + file);
  if (action === "remove") {
    if (old !== undefined) await unlink(file);
  } else {
    await access(path, constants.X_OK);
    if (old === undefined) {
      if (action === "check") throw Error("Missing " + file);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, { mode: 0o600, flag: "wx" });
    }
  }
  console.log(action, file);
}
