import type { ReactNode } from "react";

import { WIDE } from "../../components/Dialog";
import { Logo } from "../../components/Logo";
import { PlainPlate } from "../../components/PlainPlate";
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
  const wide = useMediaQuery(WIDE);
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
            <PlainPlate size={200} />
          </div>
        )}
        {children}
      </div>
      {wide && (
        <div className="auth__hero">
          <PlainPlate size={440} />
        </div>
      )}
    </main>
  );
}
