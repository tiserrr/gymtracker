// Typed keys: `t("nav.plan")` is checked against en.json at compile time.
import "i18next";

import type { defaultNS, resources } from "./index";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: typeof defaultNS;
    resources: (typeof resources)["en"];
  }
}
