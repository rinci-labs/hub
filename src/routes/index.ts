import { Elysia } from "elysia";
import { authController } from "../modules/auth/controller";
import { dashboardController } from "../modules/dashboard/controller";
import { emailController } from "../modules/email/controller";

export const routes = new Elysia()
  .use(authController)
  .use(dashboardController)
  .use(emailController);
