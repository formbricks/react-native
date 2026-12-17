import { afterEach, describe, expect, test, vi } from "vitest";
import {
  deviceLanguageSources,
  readPreferredLanguages,
  type TLanguageSources,
} from "@/sdk-core/preferred-languages";

const rn = vi.hoisted(() => ({
  turboModule: null as unknown,
  nativeModules: {} as Record<string, unknown>,
  settingsGet: (_key: string): unknown => undefined,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  TurboModuleRegistry: { get: () => rn.turboModule },
  NativeModules: rn.nativeModules,
  Settings: { get: (key: string): unknown => rn.settingsGet(key) },
  I18nManager: { getConstants: () => ({ localeIdentifier: "fr_CH" }) },
}));

const none = (): undefined => undefined;

const sources = (overrides: Partial<TLanguageSources>): TLanguageSources => ({
  platform: () => "android",
  localize: none,
  expoLocalization: none,
  appleLanguages: none,
  localeIdentifier: none,
  ...overrides,
});

const localize = (
  locales: Record<string, unknown>[],
  country = "US",
): (() => unknown) => {
  return () => ({ getLocales: () => locales, getCountry: () => country });
};

const throws = (): never => {
  throw new Error("missing");
};

describe("readPreferredLanguages", () => {
  test("takes react-native-localize's tags first", () => {
    expect(
      readPreferredLanguages(
        sources({
          localize: localize([
            { languageTag: "fr-CH", languageCode: "fr", countryCode: "CH" },
            { languageTag: "de-CH", languageCode: "de", countryCode: "CH" },
          ]),
          expoLocalization: () => ({
            getLocales: () => [{ languageTag: "en-US" }],
          }),
          localeIdentifier: () => "en_US",
        }),
      ),
    ).toEqual(["fr-CH", "de-CH"]);
  });

  test("on iOS, sends the language alone when react-native-localize filled in the device's country", () => {
    expect(
      readPreferredLanguages(
        sources({
          platform: () => "ios",
          localize: localize([
            { languageTag: "fr-US", languageCode: "fr", countryCode: "US" },
            {
              languageTag: "zh-Hant-US",
              languageCode: "zh",
              scriptCode: "Hant",
              countryCode: "US",
            },
            { languageTag: "en-US", languageCode: "en", countryCode: "US" },
            { languageTag: "de-CH", languageCode: "de", countryCode: "CH" },
          ]),
          appleLanguages: () => ["fr", "zh-Hant", "en-US", "de-CH"],
        }),
      ),
    ).toEqual(["fr", "zh-Hant", "en-US", "de-CH"]);
  });

  test("keeps react-native-localize's tags when no raw list tells which region it filled in", () => {
    expect(
      readPreferredLanguages(
        sources({
          localize: localize([
            { languageTag: "fr-US", languageCode: "fr", countryCode: "US" },
          ]),
        }),
      ),
    ).toEqual(["fr-US"]);
  });

  test("turns react-native-localize's UN region back into 419", () => {
    expect(
      readPreferredLanguages(
        sources({
          localize: localize([
            { languageTag: "es-UN", languageCode: "es", countryCode: "UN" },
          ]),
        }),
      ),
    ).toEqual(["es-419"]);
  });

  test("falls through to expo-localization when react-native-localize is missing or throws", () => {
    const expo = () => ({
      getLocales: () => [{ languageTag: "pt-BR" }, { languageTag: "en" }],
    });
    expect(readPreferredLanguages(sources({ expoLocalization: expo }))).toEqual(
      ["pt-BR", "en"],
    );
    expect(
      readPreferredLanguages(
        sources({ localize: throws, expoLocalization: expo }),
      ),
    ).toEqual(["pt-BR", "en"]);
    expect(
      readPreferredLanguages(
        sources({
          localize: () => ({ getLocales: throws }),
          expoLocalization: expo,
        }),
      ),
    ).toEqual(["pt-BR", "en"]);
  });

  test("falls through to AppleLanguages on iOS", () => {
    expect(
      readPreferredLanguages(
        sources({
          platform: () => "ios",
          expoLocalization: throws,
          appleLanguages: () => ["fr-CH", "de-CH"],
          localeIdentifier: () => "en_US",
        }),
      ),
    ).toEqual(["fr-CH", "de-CH"]);
  });

  test("never reads AppleLanguages on Android", () => {
    let read = false;
    expect(
      readPreferredLanguages(
        sources({
          appleLanguages: () => {
            read = true;
            return ["fr"];
          },
          localeIdentifier: () => "de_DE",
        }),
      ),
    ).toEqual(["de-DE"]);
    expect(read).toBe(false);
  });

  test("falls through to I18nManager's locale, with hyphens for underscores", () => {
    const read = (identifier: string): string[] =>
      readPreferredLanguages(
        sources({ appleLanguages: throws, localeIdentifier: () => identifier }),
      );
    expect(read("fr_CH")).toEqual(["fr-CH"]);
    expect(read("zh_CN_#Hans")).toEqual(["zh-Hans-CN"]);
    expect(read("en_US_POSIX")).toEqual(["en-US"]);
    expect(read("de")).toEqual(["de"]);
    expect(read("en_GB@calendar=gregorian")).toEqual(["en-GB"]);
    expect(read("ja_JP_JP_#u-ca-japanese")).toEqual(["ja-JP"]);
    expect(read("th_TH_TH_#u-nu-thai")).toEqual(["th-TH"]);
    expect(read("sr_RS_#Latn")).toEqual(["sr-Latn-RS"]);
  });

  test("drops duplicates and empty tags, keeping the first", () => {
    expect(
      readPreferredLanguages(
        sources({
          platform: () => "ios",
          appleLanguages: () => [
            "fr_CH",
            "",
            " ",
            "fr-ch",
            7,
            "de-CH",
            "fr-CH",
          ],
        }),
      ),
    ).toEqual(["fr-CH", "de-CH"]);
  });

  test("drops und tags, and moves on when a source gives only those", () => {
    expect(
      readPreferredLanguages(
        sources({
          expoLocalization: () => ({
            getLocales: () => [
              { languageTag: "und" },
              { languageTag: "UND-US" },
              { languageTag: "fr-CH" },
            ],
          }),
        }),
      ),
    ).toEqual(["fr-CH"]);
    expect(
      readPreferredLanguages(
        sources({
          expoLocalization: () => ({
            getLocales: () => [{ languageTag: "und" }],
          }),
          localeIdentifier: () => "it_IT",
        }),
      ),
    ).toEqual(["it-IT"]);
  });

  test("moves on when a source gives only empty tags", () => {
    expect(
      readPreferredLanguages(
        sources({
          expoLocalization: () => ({ getLocales: () => [{ languageTag: "" }] }),
          localeIdentifier: () => "it_IT",
        }),
      ),
    ).toEqual(["it-IT"]);
  });

  test("is empty, never English, when every source is missing or throws", () => {
    expect(readPreferredLanguages(sources({}))).toEqual([]);
    expect(
      readPreferredLanguages(
        sources({
          platform: () => "ios",
          localize: throws,
          expoLocalization: () => ({ getLocales: () => "en" }),
          appleLanguages: throws,
          localeIdentifier: throws,
        }),
      ),
    ).toEqual([]);
  });
});

describe("deviceLanguageSources", () => {
  afterEach(() => {
    rn.turboModule = null;
    delete rn.nativeModules.RNLocalize;
    delete (globalThis as { expo?: unknown }).expo;
  });

  test("looks react-native-localize up as a TurboModule, then as a legacy native module", () => {
    const legacy = { getLocales: () => [] };
    rn.nativeModules.RNLocalize = legacy;
    expect(deviceLanguageSources.localize()).toBe(legacy);
    const turbo = { getLocales: () => [] };
    rn.turboModule = turbo;
    expect(deviceLanguageSources.localize()).toBe(turbo);
  });

  test("falls back to the legacy native module when TurboModuleRegistry is missing", async () => {
    vi.resetModules();
    const legacy = { getLocales: () => [] };
    vi.doMock("react-native", () => ({
      Platform: { OS: "android" },
      TurboModuleRegistry: undefined,
      NativeModules: { RNLocalize: legacy },
    }));
    const { deviceLanguageSources: sourcesWithoutTurbo } = await import(
      "@/sdk-core/preferred-languages"
    );
    expect(sourcesWithoutTurbo.localize()).toBe(legacy);
    vi.doUnmock("react-native");
  });

  test("finds expo-localization on the expo global", () => {
    expect(deviceLanguageSources.expoLocalization()).toBeUndefined();
    const module = { getLocales: () => [] };
    (globalThis as { expo?: unknown }).expo = {
      modules: { ExpoLocalization: module },
    };
    expect(deviceLanguageSources.expoLocalization()).toBe(module);
  });

  test("reads AppleLanguages, the platform and I18nManager's locale", () => {
    rn.settingsGet = (key) => (key === "AppleLanguages" ? ["de-CH"] : null);
    expect(deviceLanguageSources.platform()).toBe("ios");
    expect(deviceLanguageSources.appleLanguages()).toEqual(["de-CH"]);
    expect(deviceLanguageSources.localeIdentifier()).toBe("fr_CH");
    expect(readPreferredLanguages()).toEqual(["de-CH"]);
  });
});
