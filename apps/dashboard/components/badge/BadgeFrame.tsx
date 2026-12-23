"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BrandMark, BrandName } from "@crumb/ui";
import cord from "./cord.webp";
import css from "./badge.module.css";
import { CORD, STAGE, sway } from "./sway";

type Who = { name: string; company: string };
const SetWho = createContext<(who: Who) => void>(() => {});

/** Lets the form write on the badge while the visitor types. */
export const useBadge = () => useContext(SetWho);

const pct = (n: number, of: number) => `${(n / of) * 100}%`;

// The two halves of the sign-up and sign-in pages: the visitor's own badge on a
// phone cord, and whatever step they are on. `site` links the logo to the
// website (Cloud); a self-hosted server's logo is only a logo.
export function BadgeFrame({ name = "", role, company = "", site, children }: Partial<Who> & { role: string; site: boolean; children: ReactNode }) {
  const [who, setWho] = useState<Who>({ name, company });
  const side = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const badge = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (side.current && stage.current && badge.current) return sway(side.current, stage.current, badge.current);
  }, []);

  const logo = <><BrandMark width={34} height={34} /><BrandName height={21} /></>;

  return (
    <main className={css.page}>
      <div ref={side} className={css.side}>
        {site ? <a className={css.logo} href="https://crumb.localhostlabs.net/" aria-label="Crumb home page">{logo}</a> : <div className={css.logo}>{logo}</div>}
        <div ref={stage} className={css.stage} aria-hidden="true">
          <div ref={badge} className={css.hang}>
            <div className={css.badge}>
              <span className={css.slot} />
              <svg className={css.face} viewBox="0 3 100 94">
                <circle cx="35" cy="43" r="4.6" />
                <circle cx="65" cy="43" r="4.6" />
                <path d="M33 61C39 72 61 72 67 61" />
              </svg>
              <span className={css.name}>{who.name.trim() || "Your name"}</span>
              <span className={css.line}>{role}</span>
              <span className={css.line}>{who.company.trim() || "Your company"}</span>
            </div>
          </div>
          <div
            className={css.cord}
            style={{ left: pct(CORD.x, STAGE), top: pct(CORD.y, 560), width: pct(CORD.w, STAGE), height: pct(CORD.h, 560) }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- the shader reads this very picture */}
            <img src={cord.src} width={cord.width} height={cord.height} alt="" />
            <canvas />
          </div>
        </div>
      </div>
      <div className={css.form}>
        <div className={css.inner}>
          <SetWho.Provider value={setWho}>{children}</SetWho.Provider>
        </div>
      </div>
    </main>
  );
}
