import { Logger } from "@/lib/common/logger";
import { AsyncStorage } from "@/lib/common/storage";

/** The SDK's one AsyncStorage key, unchanged, so saved data needs no migration. */
export const STORAGE_KEY = "formbricks-react-native";

/**
 * The one string SDK Core saves. The shell reads it once per start, as `start.saved`, and after
 * that only writes what SDK Core sends. Writes run one after another, so they land in the order
 * SDK Core sent them, and a read waits for them.
 */
export class SdkCoreStorage {
  private writes: Promise<void> = Promise.resolve();

  async read(): Promise<string | null> {
    await this.writes;
    try {
      return await AsyncStorage.getItem(STORAGE_KEY);
    } catch (error: unknown) {
      Logger.getInstance().error(
        `Could not read the SDK state from storage: ${String(error)}`,
      );
      return null;
    }
  }

  save(value: string): void {
    this.write(() => AsyncStorage.setItem(STORAGE_KEY, value));
  }

  remove(): void {
    this.write(() => AsyncStorage.removeItem(STORAGE_KEY));
  }

  private write(task: () => Promise<void>): void {
    this.writes = this.writes.then(task).catch((error: unknown) => {
      Logger.getInstance().error(
        `Could not write the SDK state to storage: ${String(error)}`,
      );
    });
  }
}
