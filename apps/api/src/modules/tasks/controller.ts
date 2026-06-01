import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { AuthManager } from "../auth/service";
import { TaskModel, type TaskModel as TaskModelType } from "./schema";
import { TaskService } from "./service";

export const taskController = new Elysia({ prefix: "/tasks" })
  .use(authHub)
  .post(
    "/",
    async ({
      auth,
      body,
      request,
    }): Promise<TaskModelType["queueResponse"]> => {
      AuthManager.requireScope(auth, "tasks:enqueue");
      const requestId = AuthManager.getRequestId(request);

      logger.info(
        {
          requestId,
          userId: auth.user.id,
          authMethod: auth.method,
          kind: body.kind,
          taskName: body.name,
        },
        "Task route accepted request",
      );

      return TaskService.enqueueTask(body, {
        requestId,
        auth,
      });
    },
    {
      auth: true,
      body: TaskModel.taskSendBody,
      response: {
        200: TaskModel.queueResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
      },
      detail: {
        tags: ["Tasks"],
        summary: "Queue a task",
      },
    },
  );
