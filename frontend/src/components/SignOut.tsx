// Signing out (and leaving the demo) from any screen. Signing out clears this device, so sets
// logged offline that have not reached the server would be lost: then it asks first, in a sheet
// over the screen, with "Keep" (focused, the safe choice) and "Sign out anyway".
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { signOut, UnsyncedWork } from "../api/queries";
import { Button, type ButtonVariant } from "./Button";
import { Sheet } from "./Sheet";

function ConfirmSheet({
  count,
  busy,
  onKeep,
  onDiscard,
}: {
  count: number;
  busy: boolean;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onKeep();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onKeep]);
  return (
    <div
      className="confirm-layer"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="sign-out-confirm"
    >
      <Sheet as="div" className="confirm-layer__sheet">
        <p id="sign-out-confirm">{t("sign_out.unsynced", { count })}</p>
        <div className="workout__actions">
          <Button ref={keep} variant="main" onClick={onKeep}>
            {t("sign_out.keep")}
          </Button>
          <Button busy={busy} onClick={onDiscard}>
            {t("sign_out.anyway")}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

/** A button that signs out, asking first if signing out would delete unsynced sets. */
export function SignOutButton({
  children,
  className,
  variant,
}: {
  children: ReactNode;
  /** For a plain styled button (the sidebar); otherwise a `Button` of `variant`. */
  className?: string;
  variant?: ButtonVariant;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [unsynced, setUnsynced] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run(discardUnsynced: boolean) {
    setBusy(true);
    setFailed(false);
    try {
      await signOut({ discardUnsynced });
      setUnsynced(null);
      await navigate({ to: "/sign-in" });
    } catch (error) {
      if (error instanceof UnsyncedWork) setUnsynced(error.count);
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const trigger = className ? (
    <button type="button" className={className} onClick={() => void run(false)}>
      {children}
    </button>
  ) : (
    <Button variant={variant} busy={busy} onClick={() => void run(false)}>
      {children}
    </Button>
  );
  return (
    <>
      {trigger}
      {failed && <p role="alert">{t("sign_out.failed")}</p>}
      {unsynced !== null && (
        <ConfirmSheet
          count={unsynced}
          busy={busy}
          onKeep={() => setUnsynced(null)}
          onDiscard={() => void run(true)}
        />
      )}
    </>
  );
}
