import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
export const key = readFileSync(
  new URL("../extension/public-key.txt", import.meta.url),
  "utf8",
).trim();
export const id = createHash("sha256")
  .update(Buffer.from(key, "base64"))
  .digest("hex")
  .slice(0, 32)
  .replace(/./g, (n) => String.fromCharCode(97 + parseInt(n, 16)));
export const firefoxId = "browser-bridge@local.invalid";
export const host = "local.browser_bridge";
