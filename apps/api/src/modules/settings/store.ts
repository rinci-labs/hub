import { logger } from "../../libs/logger";
import {
  AuthSettingsPatchSchema,
  AuthSettingsSchema,
  defaultAuthSettings,
  mergeAuthSettings,
  type AuthSettings,
  type AuthSettingsPatch,
} from "./auth-settings";
import { PlatformSettingsRepository } from "./repository";
import { setStoredTurnstileKeys } from "./turnstile-keys";

const AUTH_KEY = "auth";
/** How often each API process re-reads the settings, so every replica follows a change. */
const REFRESH_MS = 15_000;

type Listener = (settings: AuthSettings) => void;

// Read env lazily: importing this module must not parse the environment.
let current: AuthSettings | undefined;
let loaded = false;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<Listener>();

function sameSettings(a: AuthSettings, b: AuthSettings): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function publish(next: AuthSettings) {
  if (current && sameSettings(current, next)) return;
  current = next;
  for (const listener of listeners) listener(next);
}

/**
 * The sign-in settings in effect, kept in memory. `current()` never waits:
 * before the first load it returns the env defaults.
 */
export const AuthSettingsStore = {
  current(): AuthSettings {
    current ??= defaultAuthSettings();
    return current;
  },

  isLoaded(): boolean {
    return loaded;
  },

  /**
   * Read from the database. A failure keeps the last known settings. Also
   * refreshes the Turnstile keys the Cloudflare setup wizard stored, before
   * applying the settings, because the env defaults depend on whether
   * Turnstile keys exist.
   */
  async load(): Promise<AuthSettings> {
    try {
      const row = await PlatformSettingsRepository.get(AUTH_KEY);
      await AuthSettingsStore.loadTurnstileKeys();
      publish(mergeAuthSettings(row?.value));
      loaded = true;
      const { refreshSetupState } = await import("../../libs/auth");
      await refreshSetupState();
    } catch (error) {
      logger.warn({ err: error }, "Could not load sign-in settings; keeping the previous ones");
    }
    return AuthSettingsStore.current();
  },

  /** Reload the wizard-created Turnstile keys. A failure keeps the last known keys. */
  async loadTurnstileKeys(): Promise<void> {
    try {
      const { CloudflareRepository } = await import("../cloudflare/repository");
      setStoredTurnstileKeys(await CloudflareRepository.readTurnstileKeys());
    } catch (error) {
      logger.warn(
        { errName: error instanceof Error ? error.name : "Error" },
        "Could not load the stored Turnstile keys; keeping the previous ones",
      );
    }
  },

  /** The overrides stored so far (only fields an admin changed). */
  async storedOverrides(): Promise<AuthSettingsPatch> {
    const row = await PlatformSettingsRepository.get(AUTH_KEY);
    const stored = row?.value ?? {};
    const parsed = AuthSettingsPatchSchema.safeParse(stored);
    if (parsed.success) return parsed.data;
    // Keep each valid field, like mergeAuthSettings, so one bad key does not
    // make the next save drop every other override.
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(stored)) {
      const field = AuthSettingsSchema.shape[key as keyof AuthSettings];
      if (field?.safeParse(value).success) kept[key] = field.parse(value);
    }
    return kept as AuthSettingsPatch;
  },

  /**
   * Save overrides and apply them in this process at once. Only the fields an
   * admin set are stored, so the others keep following the env defaults.
   */
  async save(overrides: AuthSettingsPatch, updatedBy: string | null): Promise<AuthSettings> {
    await PlatformSettingsRepository.set(AUTH_KEY, overrides as Record<string, unknown>, updatedBy);
    publish(mergeAuthSettings(overrides));
    return AuthSettingsStore.current();
  },

  /** Re-read periodically; call once at startup. */
  startRefreshing(): void {
    if (timer) return;
    timer = setInterval(() => void AuthSettingsStore.load(), REFRESH_MS);
    timer.unref?.();
  },

  stopRefreshing(): void {
    if (timer) clearInterval(timer);
    timer = undefined;
  },

  onChange(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /** Tests set settings directly. */
  setForTests(settings: AuthSettings | null): void {
    current = settings ?? undefined;
    loaded = settings !== null;
  },
};
