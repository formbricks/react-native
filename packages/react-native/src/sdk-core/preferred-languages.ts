import {
  I18nManager,
  NativeModules,
  Platform,
  Settings,
  TurboModuleRegistry,
} from "react-native";

/** Where the device's languages can come from. Each reader may return anything, or throw. */
export interface TLanguageSources {
  platform: () => string;
  /** react-native-localize's native module, when the app has it. */
  localize: () => unknown;
  /** expo-localization's native module, when the app has it. */
  expoLocalization: () => unknown;
  /** iOS only: the `AppleLanguages` setting. */
  appleLanguages: () => unknown;
  /** The one locale React Native's `I18nManager` reports, such as `fr_CH`. */
  localeIdentifier: () => unknown;
}

// The native modules are looked up, never imported: importing either package would break apps
// that don't have it installed.
export const deviceLanguageSources: TLanguageSources = {
  platform: () => Platform.OS,
  localize: () =>
    TurboModuleRegistry?.get?.("RNLocalize") ??
    (NativeModules as Record<string, unknown>).RNLocalize,
  expoLocalization: () =>
    (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo
      ?.modules?.ExpoLocalization,
  appleLanguages: () => Settings.get("AppleLanguages"),
  localeIdentifier: () => I18nManager.getConstants().localeIdentifier,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const callGetLocales = (module: unknown): Record<string, unknown>[] => {
  if (!isRecord(module) || typeof module.getLocales !== "function") return [];
  const locales: unknown = module.getLocales();
  return Array.isArray(locales) ? locales.filter(isRecord) : [];
};

const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

const comparable = (tag: string): string =>
  tag.replaceAll("_", "-").toLowerCase();

/**
 * react-native-localize gives every locale a region: one picked without a region gets the device's
 * country (`fr` on a US device reads `fr-US`), and it writes `419` as `UN`. It says nothing about
 * which it filled in, so on iOS the raw `AppleLanguages` list tells: a tag with the device's
 * country that the raw list doesn't hold goes out as its language (and script) alone. Android has
 * no raw list to compare with, so its tags go out as given.
 */
const fromLocalize = (sources: TLanguageSources): string[] => {
  const module = sources.localize();
  const locales = callGetLocales(module);
  if (locales.length === 0) return [];
  const deviceCountry =
    isRecord(module) && typeof module.getCountry === "function"
      ? asString(module.getCountry())
      : undefined;
  const raw =
    sources.platform() === "ios"
      ? new Set(stringList(sources.appleLanguages()).map(comparable))
      : null;
  return locales.flatMap((locale) => {
    const tag = asString(locale.languageTag);
    if (tag === undefined) return [];
    const language = asString(locale.languageCode);
    const country = asString(locale.countryCode);
    if (language === undefined || country === undefined) return [tag];
    const script = asString(locale.scriptCode);
    const base = script ? `${language}-${script}` : language;
    if (country === "UN") return [`${base}-419`];
    const filledIn =
      raw !== null &&
      raw.size > 0 &&
      country === deviceCountry &&
      !raw.has(comparable(tag));
    return [filledIn ? base : tag];
  });
};

const fromExpoLocalization = (sources: TLanguageSources): string[] =>
  callGetLocales(sources.expoLocalization()).flatMap((locale) => {
    const tag = asString(locale.languageTag);
    return tag === undefined ? [] : [tag];
  });

// Android's `Settings` only warns, so it is read on iOS alone.
const fromAppleLanguages = (sources: TLanguageSources): string[] =>
  sources.platform() === "ios" ? stringList(sources.appleLanguages()) : [];

/**
 * Java's `Locale.toString()`: `fr_CH`, `zh_CN_#Hans`, `en_US_POSIX`. The script moves before the
 * region, and a variant is dropped.
 */
const fromLocaleIdentifier = (sources: TLanguageSources): string[] => {
  const identifier = asString(sources.localeIdentifier());
  if (identifier === undefined) return [];
  const [language = "", region, ...rest] = (
    identifier.split("@")[0] ?? ""
  ).split("_");
  if (language === "") return [];
  // `#Hans` is a script; anything else after `#`, such as `#u-ca-japanese`, is dropped.
  const script = rest
    .map((part) => /^#([A-Za-z]{4})(?:-|$)/.exec(part)?.[1])
    .find((match) => match !== undefined);
  return [
    [language, script, region]
      .filter((part) => part !== undefined && part !== "")
      .join("-"),
  ];
};

const STEPS = [
  fromLocalize,
  fromExpoLocalization,
  fromAppleLanguages,
  fromLocaleIdentifier,
];

/**
 * The device's languages, most preferred first, as BCP-47 tags for `start.preferredLanguages`. The
 * first source that gives any wins; one that is missing or throws is skipped. Empty when none
 * gives any: SDK Core then opens the survey in its default language.
 */
export const readPreferredLanguages = (
  sources: TLanguageSources = deviceLanguageSources,
): string[] => {
  for (const step of STEPS) {
    let tags: string[];
    try {
      tags = step(sources);
    } catch {
      continue;
    }
    const seen = new Set<string>();
    const languages: string[] = [];
    for (const tag of tags) {
      const cleaned = tag.trim().replaceAll("_", "-");
      const key = cleaned.toLowerCase();
      // `und` (undetermined) names no language.
      const undetermined = key === "und" || key.startsWith("und-");
      if (cleaned === "" || undetermined || seen.has(key)) continue;
      seen.add(key);
      languages.push(cleaned);
    }
    if (languages.length > 0) return languages;
  }
  return [];
};
