import { SkeletonCard, SkeletonPill } from "@crumb/ui";

export default function Loading() {
  return <SkeletonCard title="Customer matching" after={<SkeletonPill width={80} />} lines={5} />;
}
