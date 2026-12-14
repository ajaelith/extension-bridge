export interface Settings {
  address: "127.0.0.1" | "::1" | "unix";
  port: number;
  auth: boolean;
  maxSessions: number;
}
export const defaults: Settings = {
  address: "127.0.0.1",
  port: 0,
  auth: true,
  maxSessions: 1,
};
export function validSettings(s: any): s is Settings {
  return (
    !!s &&
    ["127.0.0.1", "::1", "unix"].includes(s.address) &&
    typeof s.auth === "boolean" &&
    Number.isInteger(s.maxSessions) &&
    s.maxSessions >= 1 &&
    s.maxSessions <= 8 &&
    Number.isInteger(s.port) &&
    s.port >= 0 &&
    s.port <= 65535
  );
}
export function loadSettings(stored: unknown): Settings {
  if (stored === undefined) return defaults;
  // Older versions also stored a connection confirmation flag.
  const { confirm: _removed, ...rest } = stored as Record<string, unknown>;
  const s = { maxSessions: defaults.maxSessions, ...rest };
  if (!validSettings(s)) throw Error("Invalid settings");
  return s;
}
