/**
 * Imported first by tests that load the app: the server reads env (CORS
 * origins) while it is built at import time, before any beforeAll runs.
 */
export const SERVICE_TOKEN = "change-this-to-a-long-random-secret";

process.env.SERVICE_KEY = SERVICE_TOKEN;
