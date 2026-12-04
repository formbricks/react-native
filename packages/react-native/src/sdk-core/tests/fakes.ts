import { vi } from "vitest";
import type { TEngineListener, TSdkCoreEngine } from "@/sdk-core/shell";
import type { SdkCoreStorage } from "@/sdk-core/storage";

/** An engine the test drives by hand: it records what the shell sends. */
export class FakeEngine implements TSdkCoreEngine {
  code: string | null = null;
  listener: TEngineListener | null = null;
  sent: Record<string, unknown>[] = [];
  closed = false;

  start(code: string, listener: TEngineListener): void {
    this.code = code;
    this.listener = listener;
  }

  send(json: string): void {
    this.sent.push(JSON.parse(json) as Record<string, unknown>);
  }

  close(): void {
    this.closed = true;
  }

  /** SDK Core sends a message. */
  reply(message: Record<string, unknown>): void {
    this.listener?.onMessage(JSON.stringify(message));
  }

  ofType(type: string): Record<string, unknown>[] {
    return this.sent.filter((message) => message.type === type);
  }
}

/** Storage in memory, with the same order guarantees as the real one. */
export const fakeStorage = (
  initial: string | null = null,
): SdkCoreStorage & { value: string | null } => {
  const storage = {
    value: initial,
    read: vi.fn(() => Promise.resolve(storage.value)),
    latest: () => storage.value,
    save: vi.fn((value: string) => {
      storage.value = value;
    }),
    remove: vi.fn(() => {
      storage.value = null;
    }),
  };
  return storage as unknown as SdkCoreStorage & { value: string | null };
};
