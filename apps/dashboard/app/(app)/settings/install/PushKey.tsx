"use client";

import { useRef, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Pill } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { errorMessage } from "@/lib/action-error";
import { removePushKey, savePushKey } from "./push-actions";

function pushError(code: string): string {
  switch (code) {
    case "bad_key":        return "That isn't a Firebase service account key.";
    case "rejected":       return "Google refused this key. Make a new one and try again.";
    case "unreachable":    return "Couldn't reach Google. Try again.";
    case "demo_read_only": return "The demo is read-only.";
    default:               return errorMessage(code);
  }
}

// Push notifications for replies: one Firebase key file, picked and checked.
export function PushKey({ projectId, broken, canEdit }: { projectId: string | null; broken: boolean; canEdit: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const file = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const save = (f: File) => startTransition(async () => {
    setError(null);
    const r = await savePushKey((await f.text()).slice(0, 20_000)).catch(() => ({ ok: false as const, error: "unreachable" }));
    if (r.ok) router.refresh(); else setError(pushError(r.error));
  });
  const remove = async () => {
    if (!(await confirm({ title: "Remove the Firebase key?", body: "Phones stop getting notifications about replies.", confirmLabel: "Remove", destructive: true }))) return;
    startTransition(async () => {
      const r = await removePushKey().catch(() => ({ ok: false as const, error: "unreachable" }));
      if (r.ok) router.refresh(); else setError(pushError(r.error));
    });
  };

  return (
    <div className="col gap-2">
      <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
        <span className="text-md">Push notifications for replies</span>
        {projectId && <Pill ring ringFill={!broken}>{broken ? "Key refused" : projectId}</Pill>}
        {canEdit && (
          <>
            <input
              ref={file} type="file" accept=".json,application/json" aria-label="Firebase key file" style={{ display: "none" }}
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) save(f); }}
            />
            <Btn sm disabled={pending} onClick={() => file.current?.click()}>
              {pending ? "Checking…" : projectId ? "Replace key" : "Add Firebase key"}
            </Btn>
            {projectId && <Btn sm disabled={pending} onClick={remove}>Remove</Btn>}
          </>
        )}
      </div>
      {canEdit && !projectId && (
        <p className="text-sm muted note">
          In Firebase: Project settings, Service accounts, Generate new private key.
        </p>
      )}
      {error && <span role="alert" className="text-sm" style={{ color: "var(--err-text)" }}>{error}</span>}
    </div>
  );
}
