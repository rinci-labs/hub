import type { Account } from "./config.ts";

export class AccountStore {
  private byToken = new Map<string, Account>();

  constructor(accounts: Account[]) {
    for (const account of accounts) {
      this.byToken.set(account.token, account);
    }
  }

  fromBearer(authHeader: string | null): Account | null {
    if (!authHeader?.startsWith("Bearer ")) return null;
    return this.byToken.get(authHeader.slice(7)) ?? null;
  }
}
