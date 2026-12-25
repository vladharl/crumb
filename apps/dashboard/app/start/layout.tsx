import type { ReactNode } from "react";
import { ConfirmProvider } from "@/components/confirm";
import { ToastProvider } from "@/components/toast";
import { THEME_BOOT } from "@/components/theme";

// The get started guide fills the window: no sidebar until there is something
// behind it to open.
export default function StartLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      <ConfirmProvider><ToastProvider>{children}</ToastProvider></ConfirmProvider>
    </>
  );
}
