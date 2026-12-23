// "Delete this?" in a dialog over the screen. "Keep" comes first, so it has the focus (the safe
// choice) and Escape means Keep; only here is a button filled red (spec §8). Render it beside the
// list, not inside the row being deleted: the row disappears while this is still finishing.
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { isNetworkError } from "../api/client";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { ErrorState } from "./ErrorState";

interface ConfirmDeleteProps {
  question: string;
  /** What goes and what stays. */
  body: string;
  confirmLabel: string;
  remove: () => Promise<void>;
  onClose: () => void;
  onDeleted: () => void;
}

export function ConfirmDelete({
  question,
  body,
  confirmLabel,
  remove,
  onClose,
  onDeleted,
}: ConfirmDeleteProps) {
  const { t } = useTranslation();
  const removal = useMutation({ mutationFn: remove, onSuccess: onDeleted });
  const keep = () => {
    if (!removal.isPending) onClose();
  };

  return (
    <Dialog role="alertdialog" labelledBy="confirm-delete" onClose={keep}>
      <h2 id="confirm-delete" className="section-title">
        {question}
      </h2>
      <p>{body}</p>
      {removal.isError && (
        // Anything but silence from the server is not the connection's fault; the button tries again.
        <ErrorState body={t(isNetworkError(removal.error) ? "delete.failed" : "delete.refused")} />
      )}
      <div className="workout__actions">
        <Button onClick={keep}>
          {t("delete.keep")}
        </Button>
        <Button
          variant="danger-filled"
          busy={removal.isPending}
          onClick={() => removal.mutate()}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}

/** Says what was deleted and takes the focus, because the button that had it is gone. */
export function DeletedNote({ name }: { name: string }) {
  const { t } = useTranslation();
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => note.current?.focus(), []);
  return (
    <p ref={note} role="status" tabIndex={-1} className="deleted-note">
      {t("delete.done", { name })}
    </p>
  );
}
