import { Elysia, status } from "elysia";
import { AuthManager } from "../modules/auth/service";
import { createErrorResponse, ErrorResponses } from "../libs/errors";

export const authMacro = new Elysia({ name: "auth-macro" }).macro({
  auth: {
    async resolve({ request }) {

      const auth = await AuthManager.authenticate(request);
      if (!auth) {
        return status(
          401,
          createErrorResponse(ErrorResponses.unauthorized(), request.url),
        );
      }

      return {
        auth,
      };
    },
  },
});
