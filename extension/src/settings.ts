export interface Settings {
  address: "127.0.0.1" | "::1" | "unix";
  port: number;
  auth: boolean;
}
export const defaults: Settings = {
  address: "127.0.0.1",
  port: 0,
  auth: false,
};
export function validSettings(s: any): s is Settings {
  return (
    !!s &&
    ["127.0.0.1", "::1", "unix"].includes(s.address) &&
    typeof s.auth === "boolean" &&
    Number.isInteger(s.port) &&
    s.port >= 0 &&
    s.port <= 65535
  );
}
