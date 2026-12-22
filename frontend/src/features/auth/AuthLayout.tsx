import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { WIDE } from "../../components/Dialog";
import { Logo } from "../../components/Logo";
import { Plate } from "../../components/Plate";
import { useMediaQuery } from "../../lib/useMediaQuery";

interface AuthLayoutProps {
  children: ReactNode;
  /** The logo above the content (sign-in, check your email, the link pages). */
  logo?: boolean;
  /** The plate on the phone too; from 900 px it always stands on the right. */
  phonePlate?: boolean;
}

/**
 * The frame of the signed-out screens and setup (sign-in-*, check-email-phone,
 * link-expired-phone, setup-*): no menu, one column. On the phone the logo with its icon, the
 * plate and then the content; from 900 px the content on the left, beside a large plate, and
 * the logo 84 px high. Styles in `styles/account.css`.
 */
export function AuthLayout({ children, logo = true, phonePlate = true }: AuthLayoutProps) {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE);
  // It only decorates (the headline beside it says the same), so it has no text equivalent.
  const plate = (size: number) => (
    <Plate size={size} state="plain" top={t("sign_in.plate_top")} value={t("sign_in.plate_bottom")} label="" />
  );
  return (
    <main className="auth">
      <div className="auth__column">
        {logo && (
          <div className="auth__logo">
            <Logo size={wide ? "large" : "menu"} />
          </div>
        )}
        {!wide && phonePlate && (
          <div className="auth__plate">
            {plate(200)}
          </div>
        )}
        {children}
      </div>
      {wide && (
        <div className="auth__hero">
          {plate(440)}
        </div>
      )}
    </main>
  );
}
