import { spacing } from "@/lib/theme";

/**
 * Where the notification bell sits, and the room every screen leaves for it.
 *
 * The bell floats over the screens (it is drawn once, in `(app)/_layout.tsx`)
 * rather than living in each screen's header, so nothing on a screen knew to
 * keep out of its corner: the profile's settings gear sat right under it.
 * Instead of each screen remembering, the navigator pads the top of every
 * scene by BELL_CLEARANCE (see `bellClearance`), and a screen's content --
 * which starts at least spacing.xl into the scene -- then begins below the
 * bell with a small gap.
 *
 * ScreenHeader gives the same amount back from its own top padding, so the
 * screens with the standard header sit exactly where they did; only screens
 * that put something in the top corner themselves move down.
 */

/** The bell's distance from the top of the safe area. */
export const BELL_TOP = spacing.sm;
/** The bell's diameter. */
export const BELL_SIZE = 38;
/** How far each scene's content is pushed down for the bell: from the
 * bell's bottom edge plus a small gap, less the xl padding screens already
 * start with. */
export const BELL_CLEARANCE = BELL_TOP + BELL_SIZE + spacing.sm - spacing.xl;

/** The lesson reader is a reading surface with its own top notch; the bell
 * stays out of it (the same rule as web), so it needs no room there. */
const LESSON_ROUTE = /^\/learn\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the bell is drawn on the screen at `pathname`. */
export function bellShownAt(pathname: string): boolean {
  return !LESSON_ROUTE.test(pathname);
}

/** The top padding a scene at `pathname` needs to keep clear of the bell. */
export function bellClearance(pathname: string): number {
  return bellShownAt(pathname) ? BELL_CLEARANCE : 0;
}
