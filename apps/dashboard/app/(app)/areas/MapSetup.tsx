"use client";

import { useState } from "react";
import Link from "next/link";
import { MapImport, type ImportSource } from "./MapImport";
import s from "./editor.module.css";

// The empty state: three ways to draw the map. Also opens from the map page as "Import".
export function MapSetup({ productName, hasMap, canScan, start }: { productName: string; hasMap: boolean; canScan: boolean; start?: ImportSource }) {
  const [pick, setPick] = useState<ImportSource | null>(start ?? null);
  return (
    <div className="col gap-4">
      <div className={s.setup}>
        {canScan && (
          <button type="button" className={s.option} aria-pressed={pick === "scan"} onClick={() => setPick("scan")}>
            <strong>Scan a repo</strong>
            <span className="text-sm muted">Crumb AI drafts the map from GitHub.</span>
          </button>
        )}
        <button type="button" className={s.option} aria-pressed={pick === "agent"} onClick={() => setPick("agent")}>
          <strong>Use your own AI</strong>
          <span className="text-sm muted">Your coding agent reads the code. You paste its map.</span>
        </button>
        <Link href="/areas/edit" className={s.option}>
          <strong>Type it in</strong>
          <span className="text-sm muted">Start from a blank outline.</span>
        </Link>
      </div>
      {pick && <MapImport key={pick} source={pick} productName={productName} hasMap={hasMap} />}
    </div>
  );
}
