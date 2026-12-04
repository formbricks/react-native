import AsyncStorage from "@react-native-async-storage/async-storage";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Logger } from "@/lib/common/logger";
import { SdkCoreStorage, STORAGE_KEY } from "@/sdk-core/storage";

describe("SdkCoreStorage", () => {
  let stored: string | null;

  beforeEach(() => {
    stored = null;
    vi.mocked(AsyncStorage.getItem).mockImplementation(() =>
      Promise.resolve(stored),
    );
    vi.mocked(AsyncStorage.setItem).mockImplementation((_key, value) => {
      stored = value;
      return Promise.resolve();
    });
    vi.mocked(AsyncStorage.removeItem).mockImplementation(() => {
      stored = null;
      return Promise.resolve();
    });
  });

  test("keeps the key the SDK has always used", () => {
    expect(STORAGE_KEY).toBe("formbricks-react-native");
  });

  test("applies writes in the order they came, and a read waits for them", async () => {
    const storage = new SdkCoreStorage();

    storage.save("1");
    storage.remove();
    storage.save("2");
    storage.save("3");

    expect(await storage.read()).toBe("3");
    expect(vi.mocked(AsyncStorage.setItem).mock.calls.map((c) => c[1])).toEqual(
      ["1", "2", "3"],
    );
    expect(AsyncStorage.setItem).toHaveBeenCalledWith(STORAGE_KEY, "3");
  });

  test("remembers the latest value without reading storage", async () => {
    const storage = new SdkCoreStorage();
    expect(storage.latest()).toBeNull();

    stored = "from disk";
    expect(await storage.read()).toBe("from disk");
    expect(storage.latest()).toBe("from disk");

    storage.save("new");
    expect(storage.latest()).toBe("new");
    storage.remove();
    expect(storage.latest()).toBeNull();
  });

  test("load reads storage only while nothing was read or written", async () => {
    stored = "from disk";
    const cold = new SdkCoreStorage();
    expect(await cold.load()).toBe("from disk");
    stored = "changed on disk";
    expect(await cold.load()).toBe("from disk");
    expect(AsyncStorage.getItem).toHaveBeenCalledTimes(1);

    const warm = new SdkCoreStorage();
    warm.save("sent by SDK Core");
    expect(await warm.load()).toBe("sent by SDK Core");
    expect(AsyncStorage.getItem).toHaveBeenCalledTimes(1);
  });

  test("logs a failed write and keeps going", async () => {
    const error = vi.spyOn(Logger.getInstance(), "error");
    vi.mocked(AsyncStorage.setItem).mockRejectedValueOnce(
      new Error("disk full"),
    );
    const storage = new SdkCoreStorage();

    storage.save("lost");
    storage.save("kept");

    expect(await storage.read()).toBe("kept");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("Could not write the SDK state"),
    );
  });

  test("reads nothing, and logs it, when storage cannot be read", async () => {
    const error = vi
      .spyOn(Logger.getInstance(), "error")
      .mockImplementation(() => undefined);
    vi.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("broken"));

    expect(await new SdkCoreStorage().read()).toBeNull();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("Could not read the SDK state from storage"),
    );
  });
});
