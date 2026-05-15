import { Elysia } from "elysia";
import { emailController } from "../modules/email/controller";

export const routes = new Elysia().use(emailController);
