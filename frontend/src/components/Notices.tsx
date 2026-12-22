// Shows the app's current note (lib/notices) as a toast.
import { dismissNotice, useNotice } from "../lib/notices";
import { Toast } from "./Toast";

export function Notices() {
  const notice = useNotice();
  if (!notice) return null;
  return (
    <Toast
      key={notice.id}
      message={notice.message}
      actionLabel={notice.actionLabel}
      onAction={notice.onAction}
      onGone={() => dismissNotice(notice.id)}
    />
  );
}
