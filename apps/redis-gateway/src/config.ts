import { z } from "zod";

export interface Cluster {
  id: string;
  url: string;
}

export interface Account {
  id: string;
  token: string;
  clusters: string[];
  prefix: string;
}

export interface Config {
  port: number;
  clusters: Cluster[];
  accounts: Account[];
}

function parseClusters(env: NodeJS.ProcessEnv): Cluster[] {
  const clusters: Cluster[] = [];
  for (const [key, value] of Object.entries(env)) {
    const match = key.match(/^CLUSTER_([A-Z0-9]+)_URL$/);
    if (match && value) {
      clusters.push({ id: match[1].toLowerCase(), url: value });
    }
  }
  if (clusters.length === 0) {
    throw new Error("No clusters configured — set at least one CLUSTER_<ID>_URL");
  }
  return clusters;
}

function parseAccounts(env: NodeJS.ProcessEnv, clusterIds: Set<string>): Account[] {
  const accounts: Account[] = [];
  for (const [key, value] of Object.entries(env)) {
    const match = key.match(/^ACCOUNT_([A-Z0-9]+)_TOKEN$/);
    if (!match || !value) continue;

    const id = match[1].toLowerCase();
    const idUpper = match[1];
    const clustersRaw = env[`ACCOUNT_${idUpper}_CLUSTERS`] ?? "";
    const clusters = clustersRaw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    if (clusters.length === 0) {
      throw new Error(`Account "${id}" has no clusters — set ACCOUNT_${idUpper}_CLUSTERS`);
    }
    for (const c of clusters) {
      if (!clusterIds.has(c)) {
        throw new Error(`Account "${id}" references unknown cluster "${c}"`);
      }
    }

    const prefix = env[`ACCOUNT_${idUpper}_PREFIX`] ?? id;
    accounts.push({ id, token: value, clusters, prefix });
  }

  if (accounts.length === 0) {
    throw new Error("No accounts configured — set at least one ACCOUNT_<ID>_TOKEN");
  }
  return accounts;
}

export function loadConfig(): Config {
  const port = z.coerce.number().int().min(1).max(65535).default(3000).parse(process.env.PORT);
  const clusters = parseClusters(process.env);
  const clusterIds = new Set(clusters.map((c) => c.id));
  const accounts = parseAccounts(process.env, clusterIds);
  return { port, clusters, accounts };
}
