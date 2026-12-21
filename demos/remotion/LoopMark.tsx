import React from "react";
import { useCurrentFrame, useVideoConfig, interpolate, spring } from "remotion";

// The Crumb logo mark, same drawing as packages/ui/src/brand.tsx. The bubble
// springs up with a small rotation, then its crumb drops into place.
export const LoopMark: React.FC<{ size?: number; delay?: number }> = ({ size = 132, delay = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const bubble = spring({ frame: frame - delay, fps, config: { damping: 14, stiffness: 90 }, durationInFrames: 40 });
  const crumb = spring({ frame: frame - delay - 12, fps, config: { damping: 12, stiffness: 120 }, durationInFrames: 30 });
  const rotate = interpolate(bubble, [0, 1], [-22, 0]);

  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      style={{ overflow: "visible", transform: `rotate(${rotate}deg) scale(${bubble})`, transformOrigin: "center" }}
      aria-hidden
    >
      <path d="M91.7 42.3A44 44 0 0 1 35.9 89.8C32 88.7 25 94 17.5 96.2C13.8 97.3 11.3 94.3 12.3 90.8C14 85 13.8 75.4 11.5 72.1A44 44 0 0 1 60.8 5.4A3 3 0 0 1 62.4 9.9A20.4 20.4 0 0 0 87.5 39.9A3 3 0 0 1 91.7 42.3Z" fill="#CF470D" />
      <circle
        cx={79.4}
        cy={interpolate(crumb, [0, 1], [-20, 21.1])}
        r={13 * crumb}
        fill="#17352A"
      />
    </svg>
  );
};
