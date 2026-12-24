// While Crumb writes up a voice note: the logo's crumb leaves its bubble, hops
// along the trail and lands on a ticket, whose lines then write themselves. A
// 4-second loop (styles.ts, .voice-scene) that ends as it begins. Drawn as the
// finished ticket, which is what people who asked for less motion see.
export const SCENE_MS = 4000;

const dots = [78, 106, 134].map((x, i) => `<circle class="vs-dot vs-dot${i + 1}" cx="${x}" cy="60" r="2.5"/>`).join("");

/** `ms`: how long it has been playing, so a re-render doesn't start it over. */
export const voiceScene = (ms: number): string => `
  <svg class="voice-scene" viewBox="0 0 232 68" aria-hidden="true" style="--at:-${Math.round(ms) % SCENE_MS}ms">
    ${dots}
    <g class="vs-ticket">
      <rect class="vs-card" x="156" y="10" width="72" height="52" rx="9"/>
      <path class="vs-line vs-line1" d="M183 25h31"/>
      <path class="vs-line vs-line2" d="M168 39h48"/>
      <path class="vs-line vs-line3" d="M168 50h32"/>
    </g>
    <g class="vs-bubble"><path transform="translate(12 16.2) scale(.4)" d="M92 47A44 44 0 0 1 35.9 89.8C32 88.7 25 94 17.5 96.2C13.8 97.3 11.3 94.3 12.3 90.8C14 85 13.8 75.4 11.5 72.1A44 44 0 0 1 56.2 4.3A3 3 0 0 1 58.3 8.5A25.5 25.5 0 0 0 88.2 44.1A3 3 0 0 1 92 47Z"/></g>
    <g class="vs-x"><g class="vs-y"><circle class="vs-crumb" cx="44.5" cy="24" r="6.2"/></g></g>
  </svg>`;
