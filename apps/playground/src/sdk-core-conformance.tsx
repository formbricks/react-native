// The SDK built with SDK Core's conformance script in place of the bundled copy
// (`vite build --mode conformance`); metro.config.js points this name at it.
import Formbricks, { track } from "@formbricks/react-native-conformance";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { type JSX, useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

/**
 * Runs SDK Core's conformance script in the SDK's real hidden WebView, through the public API, in
 * the order its README sets out. The test server runs on the machine that drives the device
 * (e2e/sdk-core-conformance.e2e.js); Android reaches it through `adb reverse`.
 */

// The same port as e2e/sdk-core-conformance.e2e.js.
const CONFORMANCE_PORT = 3457;
const APP_URL = `http://127.0.0.1:${CONFORMANCE_PORT}`;
const PREFIX = "[formbricks-conformance] ";
const STORAGE_KEY = "formbricks-react-native";
const CHECKS = [
  "baseline.timers",
  "baseline.globals",
  "start.preferredLanguages",
  "http.roundTrip",
  "http.status",
  "http.otherOrigin",
  "messages.unknown",
  "survey.oneEnd",
  "survey.busy",
  "storage.order",
  "storage.saved",
  "storage.removed",
  "queue.order",
  "protocol.mismatch",
  "queue.notSetup",
];

type TRecord = { kind: string; run?: string; check?: string; ok?: boolean };

const records: TRecord[] = [];
const skippedTracks: string[] = [];
let starts = 0;

/** The results come as SDK log lines; the conformance build logs at debug. */
const captureLogs = (): void => {
  for (const method of ["log", "warn", "error"] as const) {
    const original = console[method];
    console[method] = (...args: unknown[]) => {
      const line = args.map(String).join(" ");
      const at = line.indexOf(PREFIX);
      if (at >= 0)
        records.push(JSON.parse(line.slice(at + PREFIX.length)) as TRecord);
      if (line.includes("] - track skipped: ")) skippedTracks.push(line);
      if (/\] - SDK Core .*, protocol \d+$/.test(line)) starts += 1;
      original(...args);
    };
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (done: () => boolean, ms: number): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    if (done()) return true;
  }
  return done();
};

const hasRun = (run: string) => () =>
  records.some((r) => r.kind === "run" && r.run === run);

export function SdkCoreConformance(): JSX.Element {
  // Each value is one start of the SDK: a fresh WebView and SDK Core from the same storage.
  const [mount, setMount] = useState({ start: 0, queueCalls: false });
  const [result, setResult] = useState("running");

  useEffect(() => {
    captureLogs();
    const restart = async (queueCalls = false): Promise<void> => {
      setMount(({ start }) => ({ start: start + 1, queueCalls }));
      await sleep(500);
    };
    const clearStorage = () => AsyncStorage.removeItem(STORAGE_KEY);
    const verdicts = new Map<string, boolean>();

    const run = async (): Promise<void> => {
      // Warm-up, not a check. On a cold CI simulator the first WebViews can take over 30 s to
      // load, so SDK Core misses the shell's start limit and the first runs never happen. Once
      // one WebView has loaded, later ones take a second or two, as on a real phone.
      for (let tries = 0; starts === 0 && tries < 3; tries += 1) {
        await restart();
        await waitFor(() => starts > 0, 35_000);
      }
      // 1. main, 2. restart, 3. removed
      await clearStorage();
      await restart();
      await track("conformance:main");
      await restart();
      await track("conformance:restart");
      await restart();
      await track("conformance:removed");
      // 4. arm the queue run; 5. 105 calls before ready, made as the SDK mounts (QueueCalls)
      await clearStorage();
      await track("conformance:arm:queue");
      await restart(true);
      await waitFor(hasRun("queue"), 60_000);
      // 6, 7. protocol mismatch: the call must end as not set up and never reach the copy
      await clearStorage();
      await restart();
      await track("conformance:arm:protocol-mismatch");
      await restart();
      const before = records.length;
      const skippedBefore = skippedTracks.length;
      await track("conformance:after-mismatch");
      verdicts.set(
        "protocol.mismatch",
        skippedTracks.length === skippedBefore + 1 && records.length === before,
      );
      // 8, 9. never ready: every call ends as not set up within 15 s. The clock starts at the
      // restart, so it also counts the page load; the 10 s ready limit starts once the code runs.
      await clearStorage();
      await restart();
      await track("conformance:arm:never-ready");
      await restart();
      const started = Date.now();
      const neverReadyBefore = skippedTracks.length;
      await Promise.all([1, 2, 3].map(() => track("conformance:never-ready")));
      verdicts.set(
        "queue.notSetup",
        skippedTracks.length === neverReadyBefore + 3 &&
          Date.now() - started <= 15_000,
      );
      await clearStorage();

      for (const record of records) {
        if (record.kind === "check" && record.check) {
          verdicts.set(
            record.check,
            (verdicts.get(record.check) ?? true) && record.ok === true,
          );
        }
      }
      const failed = CHECKS.filter((check) => verdicts.get(check) !== true);
      setResult(
        failed.length === 0 ? "passed" : `failed: ${failed.join(", ")}`,
      );
    };
    run().catch((error: unknown) => {
      setResult(`failed: ${String(error)}`);
    });
  }, []);

  return (
    <View style={styles.container}>
      <Text testID="sdk-core-conformance-result">{result}</Text>
      {/* A spec check: SDK Core runs in the WebView, but does the app's own Hermes have it? */}
      <Text testID="hermes-intl-locale">
        Hermes Intl.Locale: {typeof (Intl as { Locale?: unknown }).Locale}
      </Text>
      <ScrollView>
        {records.map((record, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an append-only log
          <Text key={index} style={styles.line}>
            {JSON.stringify(record)}
          </Text>
        ))}
      </ScrollView>
      {mount.start > 0 ? (
        <>
          <Formbricks
            key={mount.start}
            appUrl={APP_URL}
            workspaceId="conformance-workspace"
          />
          {/* Not the same key as `<Formbricks />`: with two siblings on one key, React loses one
              when the key changes, and that `<Formbricks />` never unmounts. */}
          {mount.queueCalls ? (
            <QueueCalls key={`queue-${mount.start.toString()}`} />
          ) : null}
        </>
      ) : null}
    </View>
  );
}

/**
 * Its effect runs right after `<Formbricks />`'s (siblings run in order), so these 105 calls wait in
 * the shell behind the mount's own `setup`, before SDK Core sends `ready`.
 */
function QueueCalls(): null {
  useEffect(() => {
    for (let n = 1; n <= 105; n += 1) void track(`conformance:queue:${n}`);
  }, []);
  return null;
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingTop: 64, paddingHorizontal: 16 },
  line: { fontSize: 9 },
});
