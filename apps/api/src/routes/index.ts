import { Elysia } from "elysia";
import { aiController } from "../modules/ai/controller";
import { authController } from "../modules/auth/controller";
import { cloudflareSetupController } from "../modules/cloudflare/controller";
import { dashboardController } from "../modules/dashboard/controller";
import { emailController } from "../modules/email/controller";
import { servicesController } from "../modules/services/controller";
import { authConfigController, brandingPublicController, settingsController } from "../modules/settings/controller";
import { taskController } from "../modules/tasks/controller";
import { templateController, templateFolderController } from "../modules/templates/controller";
import { tenantController } from "../modules/tenants/controller";
import { usageController } from "../modules/usage/controller";
import { workflowController } from "../modules/workflows/controller";

export const routes = new Elysia()
  .use(authConfigController)
  .use(brandingPublicController)
  .use(authController)
  .use(dashboardController)
  .use(emailController)
  .use(templateController)
  .use(templateFolderController)
  .use(taskController)
  .use(tenantController)
  .use(aiController)
  .use(servicesController)
  .use(settingsController)
  .use(cloudflareSetupController)
  .use(workflowController)
  .use(usageController);
