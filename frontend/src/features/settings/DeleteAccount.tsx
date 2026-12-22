// "Delete my account": everything goes, on the server and on this device (spec §5). The row
// opens a sheet (delete-account-phone); typing the account's email address is the
// confirmation, and the button stays disabled until it matches.
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import { deleteAccount } from "../../api/queries";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { Sheet } from "../../components/Sheet";

const normalise = (email: string) => email.trim().toLowerCase();

export function DeleteAccount({ email }: { email: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="row row--action settings__action settings__action--danger"
        onClick={() => setOpen(true)}
      >
        <span className="row__text">
          <span className="row__title">{t("settings.delete_heading")}</span>
        </span>
      </button>
      {open && <DeleteSheet email={email} onClose={() => setOpen(false)} />}
    </>
  );
}

function DeleteSheet({ email, onClose }: { email: string; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const matches = normalise(typed) === normalise(email);
  const remove = useMutation({
    mutationFn: () => deleteAccount(normalise(typed)),
    onSuccess: () => navigate({ to: "/sign-in" }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (matches) remove.mutate();
  };

  return (
    <Sheet
      title={t("settings.delete_heading")}
      cancel
      largeTitle
      onClose={() => !remove.isPending && onClose()}
    >
      <form className="delete-account" onSubmit={submit}>
        <p className="delete-account__body">{t("settings.delete_body")}</p>
        <Field
          label={t("settings.delete_label")}
          type="email"
          autoComplete="off"
          placeholder={t("sign_in.email_placeholder")}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          error={remove.isError ? t("settings.delete_failed") : undefined}
        />
        <Button type="submit" variant="danger" block disabled={!matches} busy={remove.isPending}>
          {t("settings.delete_button")}
        </Button>
      </form>
    </Sheet>
  );
}
