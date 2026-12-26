/** The lanes of the links that leave one shared port on one side (one owner, CODING_STANDARDS R1).
 *
 * Each link has its own point on the edge of the port box. The orthogonal router and the straight lines at a port on
 * a frame (`port-lines.ts`) put it at the same places, so a link keeps its lane when its route changes. */

/** The preferred distance between two lanes, in px: the track pitch of the orthogonal router. */
export const lanePitch = 8;

/** The distance between two of `count` lanes on a port edge of `face` px, in px. The outer lanes stay 2 px from the
 * corners of the box. */
export function laneStep(face: number, count: number, pitch = lanePitch) {
  const usable = Math.max(0, face - Math.min(4, face / 2));
  return count > 1 ? Math.min(pitch, usable / (count - 1)) : 0;
}
