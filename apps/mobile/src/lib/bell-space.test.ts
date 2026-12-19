import { BELL_CLEARANCE, BELL_SIZE, BELL_TOP, bellClearance, bellShownAt } from "./bell-space";
import { spacing } from "./theme";

const LESSON = "/learn/3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

test("screens start far enough down that their content clears the bell", () => {
  // Content begins spacing.xl into a scene; with the clearance on top it
  // lands below the bell's bottom edge, with a gap.
  expect(BELL_CLEARANCE + spacing.xl).toBeGreaterThan(BELL_TOP + BELL_SIZE);
});

test("the lesson reader has no bell, so it keeps its full height", () => {
  expect(bellShownAt(LESSON)).toBe(false);
  expect(bellClearance(LESSON)).toBe(0);
});

test("every other screen makes room for the bell", () => {
  for (const path of ["/learn", "/profile", "/settings", "/learn/library", "/plan/new"]) {
    expect(bellShownAt(path)).toBe(true);
    expect(bellClearance(path)).toBe(BELL_CLEARANCE);
  }
});
