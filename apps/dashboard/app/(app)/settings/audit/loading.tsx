import { SkeletonCard, SkeletonPill } from "@crumb/ui";

export default function Loading() {
  return <SkeletonCard title="Activity log" after={<SkeletonPill width={96} />} lines={6} />;
}
