/** A file's text, inlined by Vite at build time. */
declare module "*?raw" {
  const text: string;
  export default text;
}

/** The SDK's own version, from package.json at build time (the release sets it from the tag). */
declare const __FORMBRICKS_SDK_VERSION__: string;
