// Signing out (and leaving the demo) from any screen. Signing out clears this device, so sets
// or workouts logged offline that have not reached the server would be lost: then it asks first,
// in a dialog over the screen, with "Keep" (focused, the safe choice) and "Sign out anyway".
// While it is open, Tab stays inside it and Escape means Keep; closing it returns focus
// to the button that opened it.
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { signOut, UnsyncedWork } from "../api/queries";
import type { Unsynced } from "../offline/queue";
import { Button, type ButtonVariant } from "./Button";
import { Dialog } from "./Dialog";

function ConfirmSheet({
  unsynced,
  busy,
  onKeep,
  onDiscard,
}: {
  unsynced: Unsynced;
  busy: boolean;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  const message =
    unsynced.sets > 0
      ? t("sign_out.unsynced", { count: unsynced.sets })
      : unsynced.workouts > 0
        ? t("sign_out.unsynced_workout")
        : t("sign_out.unsynced_delete");
  return (
    // "Keep" comes first, so it has the focus; Escape means Keep unless signing out already runs.
    <Dialog role="alertdialog" labelledBy="sign-out-confirm" onClose={() => !busy && onKeep()}>
      <p id="sign-out-confirm">{message}</p>
      <div className="workout__actions workout__actions--wrap">
        <Button variant="primary" onClick={onKeep}>
          {t("sign_out.keep")}
        </Button>
        <Button variant="danger" busy={busy} onClick={onDiscard}>
          {t("sign_out.anyway")}
        </Button>
      </div>
    </Dialog>
  );
}

/** A button that signs out, asking first if signing out would delete unsynced work. */
export function SignOutButton({
  children,
  className,
  variant,
}: {
  children: ReactNode;
  /** For a plain styled button (the demo line); otherwise a `Button` of `variant`. */
  className?: string;
  variant?: ButtonVariant;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const trigger = useRef<HTMLButtonElement>(null);
  // A ref as well as state: a double tap arrives before React re-renders with `busy`.
  const running = useRef(false);
  const [unsynced, setUnsynced] = useState<Unsynced | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run(discardUnsynced: boolean) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await signOut({ discardUnsynced });
      setUnsynced(null);
      await navigate({ to: "/sign-in" });
    } catch (error) {
      if (error instanceof UnsyncedWork) setUnsynced(error);
      else setFailed(true);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function keep() {
    setUnsynced(null);
    trigger.current?.focus();
  }

  return (
    <>
      <TriggerButton
        buttonRef={trigger}
        className={className}
        variant={variant}
        busy={busy}
        onClick={() => void run(false)}
      >
        {children}
      </TriggerButton>
      {failed && <p role="alert">{t("sign_out.failed")}</p>}
      {unsynced !== null && (
        <ConfirmSheet
          unsynced={unsynced}
          busy={busy}
          onKeep={keep}
          onDiscard={() => void run(true)}
        />
      )}
    </>
  );
}

function TriggerButton({
  buttonRef,
  className,
  variant,
  busy,
  onClick,
  children,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  className?: string;
  variant?: ButtonVariant;
  busy: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  if (!className) {
    return (
      <Button ref={buttonRef} variant={variant} busy={busy} onClick={onClick}>
        {children}
      </Button>
    );
  }
  return (
    <button
      ref={buttonRef}
      type="button"
      className={className}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={busy ? undefined : onClick}
    >
      {children}
    </button>
  );
}
