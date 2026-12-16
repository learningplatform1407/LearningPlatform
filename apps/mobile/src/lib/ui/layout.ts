import { useContext } from "react";
import { useWindowDimensions } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

/**
 * Where the app stops being a phone and becomes a tablet: a left sidebar
 * above this width, a bottom tab bar below it.
 *
 * Measured, not asked -- `useWindowDimensions` rather than a device check, so
 * iPad split-screen and rotation land on the right answer. "Is this a tablet"
 * and "how much room is there right now" disagree constantly on an iPad. The
 * same number as the web sidebar's `md:` breakpoint.
 */
export const TABLET_BREAKPOINT = 768;

export function useIsTablet(): boolean {
  const { width } = useWindowDimensions();
  return width >= TABLET_BREAKPOINT;
}

/**
 * The notch tab bar's own height, above the home-indicator inset it pads for
 * (`NotchTabBar`'s `bar` and `tab` styles): 8 top, then 6/6 around a 20pt
 * icon, a 2pt gap and an 11pt label.
 */
const TAB_BAR_HEIGHT = 56;

/**
 * How much room the floating tab bar takes at the foot of the screen -- which
 * every scrolling screen inside the tab navigator has to leave for it.
 *
 * The bar is `position: "absolute"`, so it has no height in the layout and
 * pushes nothing up. Without this the end of a list sits behind it along with
 * every tap meant for it, and a scroll view cannot scroll past its own content
 * to bring it out. That was found once on the lecture reader already -- see
 * `TAB_BAR_SPACE` in learn/[id].tsx, which is larger because the reader also
 * allows for its tool notch -- and it was true of every other scrolling screen.
 *
 * Zero on a tablet, where the sidebar replaces the bar and this would only be
 * dead space at the foot of every screen.
 */
export function useTabBarSpace(): number {
  // The context rather than `useSafeAreaInsets()`, which throws when no
  // provider is mounted (see lib/overlay.tsx).
  const insets = useContext(SafeAreaInsetsContext);
  const isTablet = useIsTablet();
  if (isTablet) return 0;
  return TAB_BAR_HEIGHT + Math.max(insets?.bottom ?? 0, 8);
}
