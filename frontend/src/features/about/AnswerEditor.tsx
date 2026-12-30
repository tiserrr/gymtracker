// One answer of About you, to change, clear or put back (about-change-*, about-save-failed-*,
// about-clash-*): a sheet on the phone, a dialog on a computer. What was typed stays in the field
// whatever fails. If somebody wrote or cleared the answer meanwhile, both texts are shown and the
// person says which one stays; there is no third way, as either choice loses a text.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { type Answer, clearAnswer, outdateAbout, putBack, type Topic, writeAnswer } from "../../api/about";
import { ApiErrorClass, isNetworkError, ME_KEY } from "../../api/client";
import { Button } from "../../components/Button";
import { Dialog, WIDE } from "../../components/Dialog";
import { Sheet } from "../../components/Sheet";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { useReader } from "../agents/parts";
import { beforeWords, byline } from "./words";

/** As the server keeps them. */
const LONGEST = 500;
/** The server takes only an answer with words in it. */
const HAS_WORDS = /[\p{L}\p{N}_]/u;

type Change =
  | { kind: "save"; version: string | null }
  | { kind: "clear"; version: string }
  | { kind: "put_back"; version: string };

/** A 409 `about_changed` says how the answer is now: null if it was cleared. */
function clashOf(error: unknown): { current: Answer | null } | null {
  if (!(error instanceof ApiErrorClass) || error.code !== "about_changed") return null;
  return error.detail as { current: Answer | null };
}

interface AnswerEditorProps {
  topic: Topic;
  /** As it was when it was opened. */
  answer: Answer | null;
  onClose: () => void;
}

export function AnswerEditor({ topic, answer: opened, onClose }: AnswerEditorProps) {
  const reader = useReader();
  const { t } = reader;
  const wide = useMediaQuery(WIDE);
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const client = useQueryClient();
  const [answer, setAnswer] = useState(opened);
  const [text, setText] = useState(opened?.text ?? "");
  const [clash, setClash] = useState<{ current: Answer | null } | null>(null);
  // "Put back" or "Clear" came too late: why the field reads differently now.
  const [late, setLate] = useState<string | null>(null);
  // The clash draws the field anew, and a late "Put back" takes its button away: either way the
  // field takes the focus, and after a late "Clear" too, to show what it says now.
  useEffect(() => {
    if (clash || late) box.current?.focus();
  }, [clash, late]);

  const change = useMutation({
    // It holds what was typed, so it goes when the answer is closed.
    gcTime: 0,
    mutationFn: (asked: Change) => {
      if (asked.kind === "clear") return clearAnswer(topic, asked.version);
      if (asked.kind === "put_back") return putBack(topic, asked.version);
      return writeAnswer(topic, text, asked.version);
    },
    onSuccess: onClose,
    onError: (error, asked) => {
      // Refused as somebody else's: ask who is signed in, and the page follows.
      if (error instanceof ApiErrorClass && error.code === "csrf_failed") {
        void client.invalidateQueries({ queryKey: ME_KEY });
      }
      const found = clashOf(error);
      if (!found) {
        // Pain and limits were turned off: the page follows.
        if (error instanceof ApiErrorClass && error.code === "limits_consent_required") void outdateAbout();
        return;
      }
      // Nothing typed and "Put back" or "Clear" came too late: show how it reads now. Somebody
      // about to clear has typed nothing if they only emptied the field.
      const untouched = text === (answer?.text ?? "") || (asked.kind === "clear" && !HAS_WORDS.test(text));
      if (asked.kind !== "save" && untouched) {
        setAnswer(found.current);
        setText(found.current?.text ?? "");
        setLate(lateWords(asked.kind, found.current));
        void outdateAbout();
        return;
      }
      setClash(found);
    },
  });

  const lateWords = (kind: "clear" | "put_back", current: Answer | null) => {
    // Only "Put back" hears of this: to "Clear", a cleared answer is done.
    if (!current) return t("about.late.cleared");
    const words = kind === "clear" ? "about.late_clear" : "about.late";
    if (current.written_by === "you") return t(`${words}.by_you`);
    return t(`${words}.by_agent`, { who: current.agent ?? t("about.agent") });
  };

  const close = () => {
    if (change.isPending) return;
    // The page still shows what was there before the clash.
    if (clash) void outdateAbout();
    onClose();
  };
  const ask = (asked: Change) => {
    if (change.isPending) return;
    setLate(null);
    change.mutate(asked);
  };

  const title = t(`about.topics.${topic}`);
  const failed = change.isError && !clashOf(change.error) && (
    <p className="about__failed" role="alert">
      {t(
        isNetworkError(change.error)
          ? "about.failed.offline"
          : (change.error as ApiErrorClass).code === "limits_consent_required"
            ? "about.failed.limits_off"
            : "about.failed.server",
      )}
      {change.variables?.kind === "save" && ` ${t("about.failed.kept")}`}
    </p>
  );
  const field = (
    <textarea
      ref={box}
      className="about__box"
      aria-label={clash ? undefined : title}
      aria-labelledby={clash ? `${id}-yours` : undefined}
      maxLength={LONGEST}
      rows={4}
      value={text}
      // What is typed after Save would be lost when the answer closes.
      readOnly={change.isPending}
      onChange={(event) => setText(event.target.value)}
    />
  );
  const save = (version: string | null, variant: "primary" | "secondary", label: string) => (
    <Button
      variant={variant}
      busy={change.isPending && change.variables.kind === "save"}
      disabled={!HAS_WORDS.test(text)}
      onClick={() => ask({ kind: "save", version })}
    >
      {label}
    </Button>
  );

  let body;
  if (clash) {
    const { current } = clash;
    const said = !current
      ? t("about.clash.cleared")
      : current.written_by === "you"
        ? t("about.clash.by_you")
        : t("about.clash.by_agent", { who: current.agent ?? t("about.agent") });
    body = (
      <>
        <p className="about__clash" role="alert">
          {said}
        </p>
        {current && (
          <>
            <h3 className="about__label">{t("about.clash.saved")}</h3>
            <p className="about__saved">{current.text}</p>
            <p className="about__by">{byline(current, reader)}</p>
          </>
        )}
        <h3 id={`${id}-yours`} className="about__label">
          {t("about.clash.yours")}
        </h3>
        {field}
        {failed}
        <div className="about__actions">
          <Button onClick={close}>{t(current ? "about.clash.keep" : "about.clash.leave")}</Button>
          {save(current?.version ?? null, "secondary", t("about.clash.mine"))}
        </div>
      </>
    );
  } else {
    const before = answer?.before;
    body = (
      <>
        {late && (
          <p className="about__clash" role="alert">
            {late}
          </p>
        )}
        {field}
        {failed}
        {before && (
          <div className="about__before">
            <div>
              <p className="about__by">{beforeWords(answer, reader)}</p>
              <p className="about__old">{before.text}</p>
            </div>
            <Button
              size="small"
              busy={change.isPending && change.variables.kind === "put_back"}
              onClick={() => ask({ kind: "put_back", version: answer.version })}
            >
              {t("about.put_back")}
            </Button>
          </div>
        )}
        <div className="about__actions">
          {wide && <Button onClick={close}>{t("controls.cancel")}</Button>}
          {answer && (
            <Button busy={change.isPending && change.variables.kind === "clear"} onClick={() => ask({ kind: "clear", version: answer.version })}>
              {t("about.clear")}
            </Button>
          )}
          {save(answer?.version ?? null, "primary", t("about.save"))}
        </div>
      </>
    );
  }

  if (wide) {
    return (
      <Dialog labelledBy={`${id}-title`} onClose={close} initial={box}>
        <h2 id={`${id}-title`} className="modal__large-title t-1">
          {title}
        </h2>
        {body}
      </Dialog>
    );
  }
  return (
    <Sheet title={title} onClose={close} cancel={!clash} bare={clash !== null} largeTitle initial={box}>
      {body}
    </Sheet>
  );
}
