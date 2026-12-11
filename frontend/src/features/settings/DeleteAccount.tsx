// "Delete my account": everything goes, on the server and on this device (spec §5). Typing the
// account's email address is the confirmation; the button stays disabled until it matches.
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import { deleteAccount } from "../../api/queries";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";

const normalise = (email: string) => email.trim().toLowerCase();

export function DeleteAccount({ email }: { email: string }) {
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
    <section className="settings__section" aria-labelledby="delete-heading">
      <h2 id="delete-heading" className="section-title">
        {t("settings.delete_heading")}
      </h2>
      <form className="settings__form" onSubmit={submit}>
        <p className="warning-box">{t("settings.delete_body")}</p>
        <Field
          label={t("settings.delete_label")}
          type="email"
          autoComplete="off"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          error={remove.isError ? t("settings.delete_failed") : undefined}
        />
        <Button type="submit" disabled={!matches} busy={remove.isPending}>
          {t("settings.delete_button")}
        </Button>
      </form>
    </section>
  );
}
