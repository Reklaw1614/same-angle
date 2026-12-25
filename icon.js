// The little phone beside each instruction, seen from behind it, the way you hold it. Sliding and twisting are moved by CSS.
// Turning and tilting are drawn shapes rather than 3D, which not every browser draws the same: the nearer edge gets bigger.
const flat = [[-11, -20], [11, -20], [11, 20], [-11, 20]], bar = [[-3, 15], [3, 15]];
const shapes = { // sign 1: turn right brings the right edge nearer; tilt down sends the top edge away
  yaw: s => [s > 0 ? [[-7, -15], [7, -23], [7, 23], [-7, 15]] : [[-7, -23], [7, -15], [7, 15], [-7, 23]], [[-2, 14.6 - s * 1.2], [2, 14.6 + s * 1.2]]],
  pitch: s => [s > 0 ? [[-8, -10], [8, -10], [15, 11], [-15, 11]] : [[-15, -11], [15, -11], [8, 10], [-8, 10]], [[-3, 6.5], [3, 6.5]]],
};
export function phoneIcon(kind, sign, still = matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const [body, home] = shapes[kind]?.(sign) || [flat, bar], move = (a, b) => still || a === b ? '' : `<animate attributeName="points" dur="1.5s" repeatCount="indefinite" calcMode="spline" keyTimes="0;.12;.62;1" keySplines="0 0 1 1;.45 0 .3 1;0 0 1 1" values="${a.join(' ')};${a.join(' ')};${b.join(' ')};${b.join(' ')}"/>`;
  return `<svg viewBox="-30 -30 60 60" aria-hidden="true"><g><polygon points="${(still ? body : flat).join(' ')}">${move(flat, body)}</polygon><polyline points="${(still ? home : bar).join(' ')}">${move(bar, home)}</polyline></g></svg>`;
}
