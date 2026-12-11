// Image shim: see docker/README.md.
const { main } = await import("../../dist/db/migrate.js");
await main();
