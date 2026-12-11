import Redis from "ioredis";
import type { Cluster } from "./config.ts";

export class ClusterPool {
  private map = new Map<string, Redis>();

  constructor(clusters: Cluster[]) {
    for (const { id, url } of clusters) {
      this.map.set(
        id,
        new Redis(url, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableReadyCheck: false,
          connectTimeout: 5_000,
          commandTimeout: 5_000,
        }),
      );
    }
  }

  get(id: string): Redis | undefined {
    return this.map.get(id);
  }

  ids(): string[] {
    return Array.from(this.map.keys());
  }

  async healthCheck(): Promise<Record<string, "ok" | "error">> {
    const result: Record<string, "ok" | "error"> = {};
    await Promise.all(
      Array.from(this.map.entries()).map(async ([id, redis]) => {
        try {
          await redis.ping();
          result[id] = "ok";
        } catch {
          result[id] = "error";
        }
      }),
    );
    return result;
  }
}
