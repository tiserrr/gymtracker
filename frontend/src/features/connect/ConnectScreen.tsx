import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { api, ApiErrorClass, browser, isNetworkError, ME_KEY, type Me } from "../../api/client";
import { meQuery } from "../../api/queries";
import type { components } from "../../api/schema";
import { Button } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { Icon } from "../../components/Icon";
import { Switch } from "../../components/Switch";
import { AuthLayout } from "../auth/AuthLayout";
import { signInErrorKey } from "../auth/errorMessage";
import { Loading } from "../placeholders/Page";
import { CouldntConnect, reasonInAddress, reasonInAnswer } from "./CouldntConnect";
import { isRequestId } from "./pendingConnect";
import { quotable } from "./quotable";

type RequestOut = components["schemas"]["RequestOut"];
type Decision = components["schemas"]["Decision"];

interface ConnectScreenProps {
  /** From the address, so anything may be in them. */
  request?: string;
  error?: string;
}

/**
 * An agent sent the person here to be let in (redesign spec §8.1, connect-*). The route's guard
 * has seen to it that they are signed in and past the terms before a request is asked for.
 */
export function ConnectScreen({ request, error }: ConnectScreenProps) {
  const me = useQuery(meQuery).data;
  // As the page was opened: leaving the demo from here must not open the request on the way out.
  const [demo] = useState(me?.is_demo);
  if (error !== undefined) return <CouldntConnect reason={reasonInAddress(error)} />;
  if (!isRequestId(request)) return <CouldntConnect reason="request_not_found" />;
  // Not asked for in a demo: nobody would own the request then, and its id would be in a log.
  if (demo) return <CouldntConnect reason="not_in_demo" />;
  return <AgentsRequest key={request} id={request} me={me ?? null} />;
}

const code = (error: unknown) => (error instanceof ApiErrorClass ? error.code : "");
const isSignedOut = (error: unknown) => error instanceof ApiErrorClass && error.status === 401;

function AgentsRequest({ id, me }: { id: string; me: Me | null }) {
  const { t } = useTranslation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const address = `/api/v1/oauth/requests/${id}`;

  const request = useQuery({
    queryKey: ["connect", id],
    queryFn: () => api<RequestOut>(address, { allowUnauthenticated: true }),
    // Asked for once: the question must not change under the person's finger.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });

  // Set in the same moment as the tap: a second one can come before React draws the first.
  const sent = useRef(false);
  const answer = useMutation({
    mutationFn: (decision: Decision) =>
      api<components["schemas"]["DecisionOut"]>(`${address}/decision`, {
        method: "POST",
        json: decision,
        allowUnauthenticated: true,
      }),
    // The one place that sends the browser anywhere, and only where the server says.
    onSuccess: ({ redirect_to }) => browser.assign(redirect_to),
    onError: (error) => {
      sent.current = false;
      // Signed in anew in another tab: who that is, and their token, before the next try.
      if (code(error) === "csrf_failed") void queryClient.invalidateQueries({ queryKey: ME_KEY });
    },
  });
  const decide = (decision: Decision) => {
    if (sent.current) return;
    sent.current = true;
    answer.mutate(decision);
  };

  // Back from the agent with the Back button, the browser may show this page just as it was left.
  const { reset } = answer;
  useEffect(() => {
    const shownAgain = ({ persisted }: PageTransitionEvent) => {
      if (!persisted) return;
      sent.current = false;
      reset();
    };
    window.addEventListener("pageshow", shownAgain);
    return () => window.removeEventListener("pageshow", shownAgain);
  }, [reset]);

  // The session ended meanwhile: the guard keeps the request here, and signing in comes first.
  const signedOut = me === null || isSignedOut(request.error) || isSignedOut(answer.error);
  useEffect(() => {
    if (!signedOut) return;
    queryClient.setQueryData(ME_KEY, null);
    void router.invalidate();
  }, [signedOut, queryClient, router]);
  if (signedOut) return null;

  const reason = reasonInAnswer(code(answer.error)) ?? reasonInAnswer(code(request.error));
  if (reason) return <CouldntConnect reason={reason} />;

  return (
    <AuthLayout phonePlate={false}>
      {request.isPending && <Loading />}
      {request.isError && (
        <ErrorState
          whole
          headingLevel={1}
          title={t(isNetworkError(request.error) ? "errors.offline_title" : "errors.heading")}
          body={t(signInErrorKey(request.error))}
          onRetry={() => void request.refetch()}
        />
      )}
      {request.data && (
        <Question
          asked={request.data}
          me={me}
          answering={answer.isPending || answer.isSuccess ? answer.variables : undefined}
          failed={answer.isError ? t(signInErrorKey(answer.error)) : undefined}
          onDecide={decide}
        />
      )}
    </AuthLayout>
  );
}

/** How long the question must have been in front of the person before Allow counts. */
const IN_VIEW_MS = 700;

/**
 * Whether the question has been in view long enough to be answered. A hostile page can lay a
 * window over this one, ask for a double click and close itself after the first: the second would
 * land on Allow, unread. So the time starts again whenever this window comes to the front.
 */
function useInView(): () => boolean {
  const since = useRef(Infinity);
  useEffect(() => {
    const startAgain = () => {
      since.current = performance.now();
    };
    startAgain();
    window.addEventListener("focus", startAgain);
    window.addEventListener("pageshow", startAgain);
    document.addEventListener("visibilitychange", startAgain);
    return () => {
      window.removeEventListener("focus", startAgain);
      window.removeEventListener("pageshow", startAgain);
      document.removeEventListener("visibilitychange", startAgain);
    };
  }, []);
  return () => performance.now() - since.current >= IN_VIEW_MS;
}

const READING = "history:read";
/** What can be offered here, and its words in the catalogue. */
const PERMISSIONS = {
  [READING]: "read",
  "plans:write": "edit",
  "workouts:write": "log",
} as const;
type Permission = keyof typeof PERMISSIONS;

interface QuestionProps {
  asked: RequestOut;
  me: Me;
  /** The answer that is on its way. */
  answering?: Decision;
  failed?: string;
  onDecide: (decision: Decision) => void;
}

function Question({ asked, me, answering, failed, onDecide }: QuestionProps) {
  const { t } = useTranslation();
  // One without words here could not be explained, so it is neither shown nor granted.
  const offered = asked.scopes.filter((scope): scope is Permission => scope in PERMISSIONS);
  const [on, setOn] = useState<Permission[]>(offered);
  const inView = useInView();

  /** Changing and logging need reading (spec §8.1), so the switches move together. */
  const turn = (permission: Permission, to: boolean) =>
    setOn((before) =>
      offered.filter((other) => {
        if (to) return other === permission || other === READING || before.includes(other);
        return permission !== READING && other !== permission && before.includes(other);
      }),
    );

  const needReading = offered.filter((permission) => permission !== READING);
  const readingNeeded =
    needReading.length === 1
      ? t("connect.needed_by_one", { permission: t(`connect.${PERMISSIONS[needReading[0]!]}.label`) })
      : t("connect.needed_by_both");

  const hint = (permission: Permission) => {
    if (permission !== READING) return t(`connect.${PERMISSIONS[permission]}.hint`);
    const what = t(me.health_consent ? "connect.read.hint_with_pain" : "connect.read.hint");
    return needReading.length === 0 || on.includes(READING) ? what : `${what} ${readingNeeded}`;
  };

  // With a warning neither button is the dark one, so nothing pushes towards Allow.
  const careful = asked.client_host === null || asked.local_only;
  const quoted = asked.client_host === null ? quotable(asked.client_name) : null;
  const title = quoted
    ? t("connect.title_unverified", { name: quoted })
    : t("connect.title", {
        name: (asked.client_host !== null && asked.client_name) || t("connect.no_name"),
      });
  return (
    <>
      <h1 className="auth__title connect__title t-large">
        {title}
      </h1>
      {asked.client_host !== null && (
        <p className="connect__verified">
          <Icon name="tick" />
          <span>{t("connect.verified", { host: asked.client_host })}</span>
        </p>
      )}
      {asked.client_host === null && (
        <Warning title={t("connect.unverified")} body={t("connect.unverified_why")} />
      )}
      {asked.client_host === null && !asked.local_only && (
        <Warning
          title={
            <Trans
              i18nKey="connect.answer_goes_to"
              values={{ host: asked.redirect_host }}
              components={{ host: <span className="connect__host" /> }}
            />
          }
        />
      )}
      {asked.local_only && <Warning title={t("connect.local")} body={t("connect.local_why")} />}
      <p className={careful ? "connect__account connect__account--apart" : "connect__account"}>
        {t("connect.account", { email: me.email })}
      </p>

      <div className="grouped connect__permissions">
        {offered.map((permission) => (
          <Switch
            key={permission}
            label={t(`connect.${PERMISSIONS[permission]}.label`)}
            hint={hint(permission)}
            checked={on.includes(permission)}
            onChange={(to) => turn(permission, to)}
          />
        ))}
      </div>

      <p className="connect__never">{t("connect.never")}</p>
      <p id="connect-none" className="connect__none" role="status">
        {on.length === 0 ? t("connect.choose_one") : ""}
      </p>
      {failed && (
        <p className="auth__notice" role="alert">
          {failed}
        </p>
      )}
      <div className="connect__answer">
        <Button
          variant={careful ? "secondary" : "primary"}
          block
          disabled={on.length === 0}
          aria-describedby={on.length === 0 ? "connect-none" : undefined}
          busy={answering?.allow === true}
          onClick={() => {
            if (inView()) onDecide({ allow: true, scopes: on });
          }}
        >
          {t("connect.allow")}
        </Button>
        <Button
          block
          busy={answering?.allow === false}
          onClick={() => onDecide({ allow: false, scopes: [] })}
        >
          {t("connect.dont_allow")}
        </Button>
      </div>
    </>
  );
}

function Warning({ title, body }: { title: ReactNode; body?: string }) {
  return (
    <div className="connect__warning">
      <p className="connect__warning-title">{title}</p>
      {body && <p className="connect__warning-body">{body}</p>}
    </div>
  );
}
