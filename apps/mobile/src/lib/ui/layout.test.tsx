import { renderHook } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { TABLET_BREAKPOINT, useIsTablet, useTabBarSpace } from "./layout";

let mockWindowWidth = 390;

// A Proxy rather than a spread: spreading react-native's index reads every
// export, including the deprecated ones, which warn as they are touched.
// (pdf-reader.test.tsx mocks gesture-handler the same way, for the same
// reason.)
jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native");
  return new Proxy(actual, {
    get: (target, name) =>
      name === "useWindowDimensions"
        ? () => ({ width: mockWindowWidth, height: 844, scale: 3, fontScale: 1 })
        : target[name as keyof typeof target],
  });
});

/** A device with `bottom` points of home-indicator inset, or none at all. */
function withInset(bottom: number) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <SafeAreaInsetsContext.Provider value={{ top: 59, bottom, left: 0, right: 0 }}>
        {children}
      </SafeAreaInsetsContext.Provider>
    );
  };
}

test("a phone is not a tablet, and the breakpoint itself is", () => {
  mockWindowWidth = TABLET_BREAKPOINT - 1;
  expect(renderHook(() => useIsTablet()).result.current).toBe(false);

  mockWindowWidth = TABLET_BREAKPOINT;
  expect(renderHook(() => useIsTablet()).result.current).toBe(true);
});

test("a phone leaves room for the bar floating over its content", () => {
  mockWindowWidth = 390;
  const { result } = renderHook(() => useTabBarSpace(), { wrapper: withInset(34) });

  // The bar has no height in the layout, so without this the end of a list
  // sits behind it -- and a scroll view cannot scroll past its own content
  // to bring it out again.
  expect(result.current).toBeGreaterThan(0);
  // Tall enough for the bar and the home indicator under it.
  expect(result.current).toBe(56 + 34);
});

test("a phone without a home indicator still clears the bar", () => {
  mockWindowWidth = 390;
  const { result } = renderHook(() => useTabBarSpace(), { wrapper: withInset(0) });

  // The bar pads itself to at least 8 there, so the allowance matches.
  expect(result.current).toBe(56 + 8);
});

test("a tablet leaves no room, because the sidebar replaced the bar", () => {
  mockWindowWidth = 1024;
  const { result } = renderHook(() => useTabBarSpace(), { wrapper: withInset(20) });

  // Otherwise every tablet screen would end in a band of dead space.
  expect(result.current).toBe(0);
});

test("no safe-area provider is not a crash", () => {
  mockWindowWidth = 390;
  // `useSafeAreaInsets()` throws without a provider; the context does not,
  // and some of this app's screens render outside one (see lib/overlay.tsx).
  expect(renderHook(() => useTabBarSpace()).result.current).toBe(56 + 8);
});
