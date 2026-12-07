import { Logger } from "@/lib/common/logger";
import { sdkCore, sdkCoreStorage } from "@/sdk-core/sdk-core";
import type { TAnswer } from "@/sdk-core/shell";
import type {
  ApiErrorResponse,
  InvalidCodeError,
  MissingFieldError,
  NotSetupError,
} from "@/types/error";

type TSdkError =
  | ApiErrorResponse
  | InvalidCodeError
  | MissingFieldError
  | NotSetupError;

/** SDK Core's error code as one of the SDK's existing error types; there are no new cases. */
const toSdkError = (command: string, answer: TAnswer): TSdkError => {
  const message = answer.message;
  switch (answer.code) {
    case "not_setup":
    case "dropped":
      return { code: "not_setup", message };
    case "invalid_input":
      return command === "track"
        ? { code: "invalid_code", message }
        : { code: "missing_field", field: command };
    case "network_error":
      return { code: "network_error", message, status: 0 };
    case "forbidden":
      return { code: "forbidden", message, status: 403 };
    default:
      // `unsupported`, or a code a newer SDK Core added.
      return { code: "bad_request", message, status: 400 };
  }
};

/**
 * Runs one command and resolves once SDK Core has finished it. As before, the public methods never
 * reject. SDK Core logs a failure itself (`Global error: …`), so here it is only a debug line, and a
 * call made before setup is skipped quietly.
 */
export const runCommand = async (
  name: string,
  args: unknown,
): Promise<void> => {
  let answer: TAnswer;
  try {
    answer = await sdkCore.call(name, args);
  } catch (error) {
    // Sending to the WebView threw. Callers often drop the promise, so it must not reject.
    Logger.getInstance().debug(`${name} failed: ${String(error)}`);
    return;
  }
  if (answer.code === null) return;
  const error = toSdkError(name, answer);
  if (error.code === "not_setup") {
    Logger.getInstance().debug(`${name} skipped: ${answer.message}`);
    return;
  }
  Logger.getInstance().debug(`${name} failed: ${JSON.stringify(error)}`);
};

/** The user ID in SDK Core's saved data (spec section 4's storage shape), if any. */
export const savedUserId = (
  saved: string | null = sdkCoreStorage.latest(),
): string | null => {
  try {
    const data = JSON.parse(saved ?? "null") as {
      user?: { data?: { userId?: unknown } };
    } | null;
    const userId = data?.user?.data?.userId;
    return typeof userId === "string" ? userId : null;
  } catch {
    return null;
  }
};
