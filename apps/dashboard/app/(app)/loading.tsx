import { RouteSkeleton } from "@/components/skeletons/RouteSkeleton";

// Shown while a page loads. It draws the page being opened (by its address), so
// the first skeleton a person sees is already that page's own. The loading.tsx
// files deeper down render the same component, for moves inside one section.
export default function Loading() {
  return <RouteSkeleton />;
}
