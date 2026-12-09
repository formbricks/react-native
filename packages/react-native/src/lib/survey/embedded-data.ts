import { Logger } from "@/lib/common/logger";

/** What a host app may hand to `setEmbeddedData`. `null` removes the key; `undefined` is a no-op. */
export type TEmbeddedDataInput = Record<
  string,
  string | number | boolean | Date | null | undefined
>;

/** Embedded Data as SDK Core's `setEmbeddedData` takes it. */
export type TEmbeddedDataChanges = Record<
  string,
  string | number | boolean | null
>;

/**
 * Checks what a host passed to `setEmbeddedData` and turns it into what SDK Core takes: a Date
 * becomes an ISO string, `undefined` values are skipped, `null` stays (it removes the key). SDK Core
 * keeps the bag and its rules; this keeps nothing.
 *
 * Bad input is logged, never thrown: this runs synchronously in host code, and a broken host build
 * is worse than a skipped write. An array is refused too (`typeof [] === "object"`): it would spread
 * into junk numeric keys. An invalid Date is skipped because `toISOString()` throws on it.
 */
export const toEmbeddedDataChanges = (
  data: TEmbeddedDataInput,
): TEmbeddedDataChanges => {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    Logger.getInstance().error(
      `setEmbeddedData: expected an object, got ${data === null ? "null" : typeof data} — nothing was set`,
    );
    return {};
  }

  const changes: [string, string | number | boolean | null][] = [];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (!(value instanceof Date)) {
      changes.push([key, value]);
    } else if (Number.isNaN(value.getTime())) {
      Logger.getInstance().error(
        `setEmbeddedData: "${key}" is an invalid Date — the key was skipped`,
      );
    } else {
      changes.push([key, value.toISOString()]);
    }
  }
  // `Object.fromEntries` defines own properties, so a `__proto__` key stays data.
  return Object.fromEntries(changes);
};
