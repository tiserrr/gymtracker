import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import { verifyEmailToken } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { AuthLayout } from "./AuthLayout";

/** Takes the token out of `#token=...` and removes it from the address bar and history. */
function takeTokenFromHash(): string | null {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
  return token;
}

/**
 * The page the emailed link opens. The token travels in the fragment, which browsers never send
 * to a server, so it stays out of access logs; we read it, clear it at once (so it is not left
 * in the history or a shared screenshot), and POST it.
 */
export function Verify() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const token = useRef<string | null | undefined>(undefined);
  const [failure, setFailure] = useState<"link" | "network" | "rate_limited" | null>(null);

  const attempt = useCallback(() => {
    const sent = token.current
      ? verifyEmailToken(token.current)
      : Promise.reject(new ApiErrorClass("link_invalid", 400));
    sent.then(
      (me) => navigate({ to: me.needs_terms ? "/onboarding" : "/", replace: true }),
      (error: unknown) => {
        // Offline or rate limited: the link was not spent, so the same one can be tried again.
        const code = error instanceof ApiErrorClass ? error.code : null;
        if (code === NETWORK_ERROR) setFailure("network");
        else if (code === "rate_limited") setFailure("rate_limited");
        else setFailure("link");
      },
    );
  }, [navigate]);

  useEffect(() => {
    // Links are single-use: in development React runs effects twice, so read and send once.
    if (token.current !== undefined) return;
    token.current = takeTokenFromHash();
    attempt();
  }, [attempt]);

  return (
    <AuthLayout title={t(failure === null ? "verify.heading" : "sign_in.heading")}>
      {failure === "link" && (
        <ErrorState
          title={t("verify.failed_heading")}
          body={t("verify.failed_body")}
          action={
            <Link to="/sign-in" className={buttonClass("primary")}>
              {t("verify.new_link")}
            </Link>
          }
        />
      )}
      {(failure === "network" || failure === "rate_limited") && (
        <ErrorState
          body={t(failure === "network" ? "errors.network" : "errors.rate_limited")}
          onRetry={() => {
            setFailure(null);
            attempt();
          }}
        />
      )}
      {failure === null && (
        <p className="mute" role="status">
          {t("app.loading")}
        </p>
      )}
    </AuthLayout>
  );
}
