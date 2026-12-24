"use client";

import { useState } from "react";
import { Dropdown } from "@crumb/ui";
import { Snippet } from "./CopySnippetButton";

export type MobileSdk = { id: string; label: string; file?: string; code: string };

// One platform at a time, picked from a dropdown (like the signing examples).
export function MobileSdks({ sdks }: { sdks: MobileSdk[] }) {
  const [active, setActive] = useState(0);
  const sdk = sdks[active]!;
  return (
    <div className="col gap-3">
      <div className="row gap-3" style={{ alignItems: "center", flexWrap: "wrap" }}>
        <Dropdown
          size="sm"
          ariaLabel="Platform"
          value={String(active)}
          onChange={v => setActive(Number(v))}
          buttonStyle={{ width: "auto", minWidth: 140 }}
          className="dd-inline"
          options={sdks.map((s, i) => ({ value: String(i), label: s.label }))}
        />
        {sdk.file && (
          <a href={sdk.file} download className="text-sm" style={{ color: "var(--ink)" }}>
            Download the {sdk.label} SDK
          </a>
        )}
      </div>
      <Snippet title={`${sdk.label} example`} code={sdk.code} />
    </div>
  );
}
