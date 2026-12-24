import { SkeletonBlock, SkeletonCircle, SkeletonLine } from "@crumb/ui";
import s from "./team.module.css";

// page.tsx's tabs, then the list of people.
export default function Loading() {
  return (
    <div className="col gap-4" aria-hidden>
      <SkeletonBlock width={380} height={32} />
      <div className={`card ${s.card}`}>
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className={s.line}>
            <SkeletonCircle size={30} />
            <div className={`col gap-1 ${s.grow}`}><SkeletonLine width="30%" /><SkeletonLine width="22%" height={10} /></div>
            <SkeletonLine width={60} />
          </div>
        ))}
      </div>
    </div>
  );
}
