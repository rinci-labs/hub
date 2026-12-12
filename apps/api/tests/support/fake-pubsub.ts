import type { RedisSubscriberLike } from "../../src/libs/events";
import type { RedisLike } from "../../src/libs/redis";

/**
 * An in-memory Redis pub/sub for realtime tests: `client` is the shared
 * command connection (publish), `subscriber()` hands out subscriber
 * connections that receive what is published to channels they subscribed.
 */
export function createFakePubSub() {
  const published: Array<{ channel: string; message: string }> = [];
  const subscribers: FakeSubscriber[] = [];
  let failPublish = false;
  let failSubscribe = false;

  class FakeSubscriber implements RedisSubscriberLike {
    readonly channels = new Set<string>();
    readonly calls: string[] = [];
    private readonly listeners: Array<(channel: string, message: string) => void> = [];

    async subscribe(channel: string) {
      this.calls.push(`subscribe ${channel}`);
      if (failSubscribe) throw new Error("subscribe failed");
      this.channels.add(channel);
      return 1;
    }

    async unsubscribe(channel: string) {
      this.calls.push(`unsubscribe ${channel}`);
      this.channels.delete(channel);
      return 0;
    }

    on(_event: "message", listener: (channel: string, message: string) => void) {
      this.listeners.push(listener);
      return this;
    }

    deliver(channel: string, message: string) {
      if (!this.channels.has(channel)) return;
      for (const listener of this.listeners) listener(channel, message);
    }
  }

  const notImplemented = async (): Promise<never> => {
    throw new Error("not implemented in the fake");
  };

  const client: RedisLike = {
    ping: async () => "PONG",
    get: notImplemented,
    incr: notImplemented,
    incrby: notImplemented,
    pttl: notImplemented,
    pexpire: notImplemented,
    set: notImplemented,
    async publish(channel: string, message: string) {
      if (failPublish) throw new Error("publish failed");
      published.push({ channel, message });
      for (const subscriber of subscribers) subscriber.deliver(channel, message);
      return subscribers.filter((subscriber) => subscriber.channels.has(channel)).length;
    },
  };

  return {
    client,
    published,
    subscribers,
    subscriber: async () => {
      const subscriber = new FakeSubscriber();
      subscribers.push(subscriber);
      return subscriber;
    },
    failPublish(value: boolean) {
      failPublish = value;
    },
    failSubscribe(value: boolean) {
      failSubscribe = value;
    },
    /** Publish like another process (the worker) would. */
    async emit(channel: string, payload: unknown) {
      await client.publish!(channel, typeof payload === "string" ? payload : JSON.stringify(payload));
    },
  };
}

export type FakePubSub = ReturnType<typeof createFakePubSub>;

/** Wait until `check` passes (or time out). */
export async function until(check: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("condition not met in time");
    await Bun.sleep(5);
  }
}
