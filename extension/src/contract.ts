import methods from "../../protocol/methods.json";
export { methods };
const size = (s: unknown, max: number) =>
  typeof s === "string" &&
  s.length > 0 &&
  new TextEncoder().encode(s).length <= max;
export function valid(q: any): boolean {
  if (
    q?.jsonrpc !== "2.0" ||
    !size(q.id, 80) ||
    typeof q.method !== "string" ||
    !Object.hasOwn(methods, q.method)
  )
    return false;
  const schema = methods[q.method as keyof typeof methods];
  const p = q.params;
  if (
    !p ||
    typeof p !== "object" ||
    Array.isArray(p) ||
    Object.keys(p).some((k) => !Object.hasOwn(schema, k))
  )
    return false;
  return Object.entries(schema).every(([k, type]) => {
    const v = p[k];
    if (type === "string") return size(v, 2048);
    if (type === "optional-number")
      return v === undefined || (Number.isInteger(v) && v >= 0 && v <= 10000);
    return type === "number" && Number.isInteger(v) && Math.abs(v) <= 2000;
  });
}
