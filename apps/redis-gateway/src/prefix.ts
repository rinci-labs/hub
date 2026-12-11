export function withPrefix(prefix: string, key: string): string {
  return `${prefix}:${key}`;
}

export function withoutPrefix(prefix: string, key: string): string {
  const p = `${prefix}:`;
  return key.startsWith(p) ? key.slice(p.length) : key;
}
