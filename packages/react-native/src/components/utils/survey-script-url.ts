/**
 * The renderer's URL on the app URL's server, keeping a path-based deployment's path. Built as a
 * string: React Native's own `URL` (outside Expo) has no setters, so `url.pathname = …` throws.
 */
export const getSurveyScriptUrl = (appUrl?: string): string | null => {
  const match = /^(https?:\/\/[^/?#]+)([^?#]*)/i.exec(appUrl ?? "");
  if (!match) return null;
  const path = match[2].endsWith("/") ? match[2] : `${match[2]}/`;
  return `${match[1]}${path}js/surveys.umd.cjs`;
};
