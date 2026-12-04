/** A message the survey page posts, as `SurveyWebView` handles it. */
export type TSurveyMessage =
  | { kind: "rendered" | "displayCreated" | "close" | "loadError" }
  | { kind: "responseCreated" | "finished"; responseId: string | undefined }
  | { kind: "openUrl"; url: string }
  | { kind: "cardRect" | "console"; data: unknown };

/** Reads one message from the survey page; `null` for anything it doesn't know. */
export const parseSurveyMessage = (raw: string): TSurveyMessage | null => {
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    typeof message !== "object" ||
    message === null ||
    Array.isArray(message)
  ) {
    return null;
  }
  const record = message as Record<string, unknown>;
  // Renderers before Formbricks 6.3 send no response id.
  const responseId =
    typeof record.responseId === "string" ? record.responseId : undefined;
  const params = record.onOpenExternalURLParams as
    | { url?: unknown }
    | undefined;

  if (record.type === "CardRect")
    return { kind: "cardRect", data: record.data };
  if (record.type === "Console") return { kind: "console", data: record.data };
  if (record.onSurveyRendered === true) return { kind: "rendered" };
  if (record.onDisplayCreated === true) return { kind: "displayCreated" };
  if (record.onResponseCreated === true)
    return { kind: "responseCreated", responseId };
  if (record.onFinished === true) return { kind: "finished", responseId };
  if (record.onClose === true) return { kind: "close" };
  if (record.onLoadError === true) return { kind: "loadError" };
  if (record.onOpenExternalURL === true && typeof params?.url === "string") {
    return { kind: "openUrl", url: params.url };
  }
  return null;
};
