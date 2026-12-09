import {
  getAppearance,
  setAppearance as setAppearanceState,
  type TAppearance,
} from "@/lib/common/appearance";
import { Logger } from "@/lib/common/logger";
import {
  type TEmbeddedDataInput,
  toEmbeddedDataChanges,
} from "@/lib/survey/embedded-data";
import { runCommand } from "@/sdk-core/commands";

type TAttributeValue = string | number | Date;

// An invalid Date is skipped, as `setEmbeddedData` does: `toISOString()` would throw.
const toJsonAttributes = (
  attributes: Record<string, TAttributeValue>,
): Record<string, string | number> => {
  const json: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (!(value instanceof Date)) {
      json[key] = value;
    } else if (Number.isNaN(value.getTime())) {
      Logger.getInstance().error(
        `setAttributes: "${key}" is an invalid Date — the key was skipped`,
      );
    } else {
      json[key] = value.toISOString();
    }
  }
  return json;
};

export const track = async (name: string): Promise<void> => {
  await runCommand("track", { code: name });
};

export const setUserId = async (userId: string): Promise<void> => {
  await runCommand("setUserId", { userId });
};

export const setAttribute = async (
  key: string,
  value: string | number | Date,
): Promise<void> => {
  await setAttributes({ [key]: value });
};

export const setAttributes = async (
  attributes: Record<string, string | number | Date>,
): Promise<void> => {
  await runCommand("setAttributes", {
    attributes: toJsonAttributes(attributes),
  });
};

export const setLanguage = async (language: string): Promise<void> => {
  await runCommand("setLanguage", { language });
};

/**
 * Set how surveys render: "light" (default), "dark", or "system" to follow the app's own theme
 * (`Appearance.getColorScheme()`), not the phone's. Apps that keep their theme only in JS must pass
 * "light" or "dark" themselves.
 *
 * Synchronous: the shell applies it at once, so it works before `setup()`; an open survey switches
 * in place and keeps its answers. SDK Core is told too. Kept across `logout()`, forgotten on app
 * restart, and never sent to the server. An unknown value logs an error and falls back to light.
 */
export const setAppearance = (appearance: TAppearance): void => {
  setAppearanceState(appearance);
  void runCommand("setAppearance", { appearance: getAppearance() });
};

export const logout = async (): Promise<void> => {
  await runCommand("logout", {});
};

/**
 * Attach Embedded Data to future responses without tying it to a trigger (ENG-1844). Merges into the
 * in-memory bag, last write wins per key; `{ key: null }` removes a key and `undefined` values are
 * skipped. Values land only on the survey's declared *ingested* fields — anything else is dropped
 * and logged by the renderer, never fatal.
 *
 * Synchronous and network-free on purpose, unlike the queued methods above: calling it on every
 * screen change is free, and a host legitimately pushes context before the SDK is ready.
 *
 * ```ts
 * setEmbeddedData({ screen: "checkout", plan: "pro" });
 * setEmbeddedData({ screen: null }); // remove one key
 * ```
 */
export const setEmbeddedData = (data: TEmbeddedDataInput): void => {
  const changes = toEmbeddedDataChanges(data);
  if (Object.keys(changes).length > 0) {
    void runCommand("setEmbeddedData", { data: changes });
  }
};

/**
 * Remove one Embedded Data key, or clear the whole bag when called with no argument — logout, or a
 * hard context switch. Synchronous, no network. A key that evaluated to `undefined` is a no-op, not
 * a full clear: the arity is forwarded, so only a literal zero-argument call wipes everything.
 */
export const clearEmbeddedData = (...args: [] | [key: string]): void => {
  if (args.length === 0) {
    void runCommand("clearEmbeddedData", {});
  } else if (typeof args[0] === "string") {
    void runCommand("clearEmbeddedData", { key: args[0] });
  } else {
    Logger.getInstance().error(
      "clearEmbeddedData: expected a field name — nothing was cleared (call with no argument to clear everything)",
    );
  }
};

export {
  Formbricks,
  Formbricks as default,
  type FormbricksProps,
} from "@/components/formbricks";
export type { TAppearance } from "@/lib/common/appearance";
export type { TEmbeddedDataInput } from "@/lib/survey/embedded-data";
