import type { ParseKeys } from "i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";

/** The catalogue key explaining an API failure on the sign-in screens. */
export function signInErrorKey(error: unknown): ParseKeys {
  const code = error instanceof ApiErrorClass ? error.code : "";
  switch (code) {
    case NETWORK_ERROR:
      return "errors.network";
    case "rate_limited":
      return "errors.rate_limited";
    case "invalid_input":
      return "errors.invalid_email";
    case "demo_busy":
      return "errors.demo_busy";
    default:
      return "errors.unknown";
  }
}
