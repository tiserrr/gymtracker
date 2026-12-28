import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import { providersQuery, startDemo, startEmailSignIn } from "../../api/queries";
import { Button, buttonClass } from "../../components/Button";
import { Field } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { keptRequest } from "../connect/pendingConnect";
import { AuthLayout } from "./AuthLayout";
import { CheckEmail } from "./CheckEmail";
import { signInErrorKey } from "./errorMessage";

const GOOGLE_START = "/api/v1/auth/google/start";

/** Codes the Google routes send back as `/sign-in?error=...`. */
function googleFailureKey(code: unknown) {
  switch (code) {
    case undefined:
      return null;
    case "access_denied":
      return "sign_in.failed.access_denied";
    case "rate_limited":
      return "errors.rate_limited";
    default:
      return "sign_in.failed.sign_in_failed";
  }
}

export function SignIn() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const search = useLocation({ select: (location) => location.search as { error?: unknown } });
  const providers = useQuery(providersQuery);
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<{ to: string; connecting: boolean } | null>(null);

  const emailLink = useMutation({
    mutationFn: ({ to, connecting }: { to: string; connecting: boolean }) =>
      startEmailSignIn(to, connecting),
    onSuccess: (_, asked) => setSent(asked),
  });
  const demo = useMutation({
    mutationFn: startDemo,
    onSuccess: () => navigate({ to: "/" }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    emailLink.mutate({ to: email.trim(), connecting: keptRequest() !== null });
  };

  const googleFailure = googleFailureKey(search.error);

  return (
    <AuthLayout>
      {sent ? (
        <CheckEmail
          email={sent.to}
          connecting={sent.connecting}
          onUseAnother={() => {
            emailLink.reset();
            setSent(null);
          }}
        />
      ) : (
        <>
          <h1 className="auth__title t-large">{t("sign_in.title")}</h1>
          <p className="auth__lead">{t("sign_in.intro")}</p>
          {googleFailure && (
            <p className="auth__notice" role="alert">
              {t(googleFailure)}
            </p>
          )}
          {providers.data?.google && (
            <a href={GOOGLE_START} className={buttonClass("secondary", "regular", true)}>
              {t("sign_in.google")}
            </a>
          )}
          <form className="auth__form" onSubmit={submit}>
            <p className="auth__or">
              {t(providers.data?.google ? "sign_in.or_email" : "sign_in.by_email")}
            </p>
            <Field
              label={t("sign_in.email_label")}
              type="email"
              name="email"
              autoComplete="email"
              placeholder={t("sign_in.email_placeholder")}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              error={emailLink.isError ? t(signInErrorKey(emailLink.error)) : undefined}
            />
            <Button type="submit" variant="primary" block busy={emailLink.isPending}>
              {t("sign_in.email_submit")}
            </Button>
          </form>
          <div className="auth__links">
            {providers.data?.demo && (
              <button
                type="button"
                className="auth__link"
                aria-busy={demo.isPending || undefined}
                onClick={() => !demo.isPending && demo.mutate()}
              >
                {t("sign_in.demo")}
                <Icon name="chevron-right" />
              </button>
            )}
            <Link to="/privacy" className="auth__link auth__link--end">
              {t("sign_in.privacy")}
            </Link>
          </div>
          {providers.data?.demo && <p className="auth__note">{t("sign_in.demo_note")}</p>}
          {demo.isError && (
            <p className="auth__notice" role="alert">
              {t(signInErrorKey(demo.error))}
            </p>
          )}
        </>
      )}
    </AuthLayout>
  );
}
