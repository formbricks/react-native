import { Linking } from "react-native";
import { describe, expect, test, vi } from "vitest";
import { openExternalUrl } from "@/components/survey-web-view";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  KeyboardAvoidingView: () => null,
  Linking: { openURL: vi.fn() },
  Modal: () => null,
  StyleSheet: { create: (styles: unknown) => styles },
  View: () => null,
}));

// Every link the survey page follows off the app URL's origin comes here, mailto: and tel: too.
describe("openExternalUrl", () => {
  test("opens web, mail and phone links", async () => {
    for (const url of [
      "https://formbricks.com/",
      "http://example.com/",
      "mailto:hola@formbricks.com",
      "tel:+491234",
    ]) {
      await openExternalUrl(url);
    }

    expect(vi.mocked(Linking.openURL).mock.calls.map(([url]) => url)).toEqual([
      "https://formbricks.com/",
      "http://example.com/",
      "mailto:hola@formbricks.com",
      "tel:+491234",
    ]);
  });

  test("opens no other scheme", async () => {
    for (const url of [
      "javascript:alert(1)",
      "intent://scan#Intent;scheme=zxing;end",
      "file:///etc/hosts",
      "someapp://do-something",
    ]) {
      await openExternalUrl(url);
    }

    expect(Linking.openURL).not.toHaveBeenCalled();
  });
});
