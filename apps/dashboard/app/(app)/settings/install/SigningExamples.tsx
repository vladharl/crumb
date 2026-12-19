"use client";

import { useState } from "react";
import { Dropdown } from "@crumb/ui";
import { Snippet } from "./CopySnippetButton";

export function SigningExamples({ examples }: { examples: Array<{ label: string; code: string }> }) {
  const [active, setActive] = useState(0);
  const ex = examples[active]!;
  return (
    <div className="col gap-3">
      <Dropdown
        size="sm"
        ariaLabel="Server language"
        value={String(active)}
        onChange={v => setActive(Number(v))}
        buttonStyle={{ width: "auto", minWidth: 140 }}
        className="dd-inline"
        options={examples.map((e, i) => ({ value: String(i), label: e.label }))}
      />
      <Snippet title={`${ex.label} example`} code={ex.code} />
    </div>
  );
}
