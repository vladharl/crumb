import { may } from "@/lib/permissions";
import "server-only";
import { isCloud } from "@/lib/tier";
import { licensed } from "@/lib/license";

// Who gets health information protection (PHI redaction, OCR on files, the
// vault and PHI reports). Same gate as SSO: on Crumb Cloud a workspace on an
// Enterprise contract (workspaces.enterprise); self-hosted, a valid
// CRUMB_LICENSE_KEY that lists "phi" (lib/license).
export function phiEntitled(ws: { enterprise: boolean }): boolean {
  return isCloud() ? ws.enterprise : licensed("phi");
}

/** Health information protection is on: entitled and "phi" in redact_kinds. */
export function phiOn(ws: { enterprise: boolean; redactKinds: string[] | null }): boolean {
  return phiEntitled(ws) && (ws.redactKinds ?? []).includes("phi");
}

/** May this teammate open originals and review reports? */
export const isPhiReviewer = (user: Parameters<typeof may>[0]): boolean => may(user, "phi.open");
