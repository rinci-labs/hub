import { app } from "./app";
import { logger } from "./libs/logger";
import { env } from "./config/env";

app.listen(env.PORT, () => {
  logger.info(`Server listening on http://localhost:${env.PORT}`);
});
