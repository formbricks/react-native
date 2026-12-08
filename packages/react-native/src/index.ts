import {
  getAppearance,
  setAppearance as setAppearanceState,
  type TAppearance,
} from "@/lib/common/appearance";
import { Logger } from "@/lib/common/logger";
import {
  EmbeddedDataStore,
  type TEmbeddedDataInput,
} from "@/lib/survey/embedded-data";
import { runCommand, savedUserId } from "@/sdk-core/commands";
import { sdkCore, sdkCoreStorage } from "@/sdk-core/sdk-core";

// SDK Core ignores a longer user ID, and keeps its Embedded Data.
const MAX_USER_ID_LENGTH = 255;

// An invalid Date is skipped, as `setEmbeddedData` does: `toISOString()` would throw.
const toJsonAttributes = (
  attributes: Record<string, string | number | Date>,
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

// Embedded Data goes to a running SDK Core, and waits behind calls made before it, so a `setUserId`
// or `logout` still waiting can't clear a later value. With nothing waiting, a copy that isn't
// running yet gets the whole bag when it sends `ready`.
const sendsInOrder = (): boolean =>
  sdkCore.isReady() || sdkCore.hasWaitingCalls();

export const track = async (name: string): Promise<void> => {
  await runCommand("track", { code: name });
};

const isOtherUser = (saved: string | null, userId: string): boolean => {
  const current = savedUserId(saved);
  return (
    current !== null &&
    current !== "" &&
    current !== userId &&
    userId.length <= MAX_USER_ID_LENGTH
  );
};

export const setUserId = async (userId: string): Promise<void> => {
  // SDK Core clears Embedded Data when the user changes, and so must the copy kept here: at the
  // call, before anything async, so the command keeps its place and Embedded Data set right after
  // it survives. Before the first read of this run the saved user isn't known yet; that read
  // starts before the command is queued, so it sees the user from before this call, and only what
  // the bag held at the call is cleared then.
  const bag = EmbeddedDataStore.getInstance();
  const read = sdkCoreStorage.isLoaded() ? null : sdkCoreStorage.load();
  if (read === null && isOtherUser(sdkCoreStorage.latest(), userId)) {
    bag.clearEmbeddedData();
  }
  const held = bag.getSnapshot();
  const done = runCommand("setUserId", { userId });
  if (read !== null && isOtherUser(await read, userId)) {
    bag.removeUnchanged(held);
  }
  await done;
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
  EmbeddedDataStore.getInstance().clearEmbeddedData();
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
  const accepted = EmbeddedDataStore.getInstance().setEmbeddedData(data);
  if (sendsInOrder() && Object.keys(accepted).length > 0) {
    void runCommand("setEmbeddedData", { data: accepted });
  }
};

/**
 * Remove one Embedded Data key, or clear the whole bag when called with no argument — logout, or a
 * hard context switch. Synchronous, no network. A key that evaluated to `undefined` is a no-op, not
 * a full clear: the arity is forwarded, so only a literal zero-argument call wipes everything.
 */
export const clearEmbeddedData = (...args: [] | [key: string]): void => {
  EmbeddedDataStore.getInstance().clearEmbeddedData(...args);
  if (!sendsInOrder()) return;
  if (args.length === 0) {
    void runCommand("clearEmbeddedData", {});
  } else if (typeof args[0] === "string") {
    void runCommand("clearEmbeddedData", { key: args[0] });
  }
};

export {
  Formbricks,
  Formbricks as default,
  type FormbricksProps,
} from "@/components/formbricks";
export type { TAppearance } from "@/lib/common/appearance";
export type { TEmbeddedDataInput } from "@/lib/survey/embedded-data";
