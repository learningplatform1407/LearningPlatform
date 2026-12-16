// Expo CLI commands (start/lint/export) load .env automatically; Jest does
// not. Tests never need real Supabase credentials — set safe placeholders
// so importing modules that construct the Supabase client doesn't throw.
process.env.EXPO_PUBLIC_SUPABASE_URL ??= "https://test.supabase.co";
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
process.env.EXPO_PUBLIC_API_URL ??= "http://localhost:8000";

// The native module backing AsyncStorage isn't available in the Jest
// environment; the package ships an official in-memory mock for tests.
// async-storage 2.x (the version SDK 58 pins) has no "exports" map, so the
// mock has to be required by its real path rather than a "./jest" subpath.
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// Gestures: the package ships the mock its own test utilities expect, which
// is what lets fireGestureHandler drive the lecture PDF's pinch under Jest.
require("react-native-gesture-handler/jestSetup");

// expo-image's native view has no Jest build. A plain View keeps the page
// images renderable and, unlike the real one, lets a test say "this image
// loaded, and it is this many pixels across" by firing `load` itself.
jest.mock("expo-image", () => {
  const React = require("react");
  const { View } = require("react-native");
  const Image = React.forwardRef((props, ref) => React.createElement(View, { ...props, ref }));
  Image.displayName = "Image";
  return { __esModule: true, Image };
});

// Skia draws the ink. Its native module has no Jest build and the package
// ships no mock of its own, so the drawing elements become plain Views that
// keep their props -- which is more useful than the real thing here: a test
// can read back the exact path, colour and width a stroke was drawn with,
// where a real canvas would only give pixels.
jest.mock("@shopify/react-native-skia", () => {
  const React = require("react");
  const { View } = require("react-native");
  // A default testID per element -- overridden by a real one, since the
  // component's own props come last -- so a test can ask for "the paths"
  // without reaching into the element tree.
  const element = (name) => {
    const Component = (props) =>
      React.createElement(View, { testID: `skia-${name.toLowerCase()}`, ...props });
    Component.displayName = name;
    return Component;
  };
  return {
    __esModule: true,
    Canvas: element("Canvas"),
    Group: element("Group"),
    Path: element("Path"),
    Rect: element("Rect"),
    RoundedRect: element("RoundedRect"),
    Image: element("SkiaImage"),
    Skia: {
      Path: { MakeFromSVGString: (svg) => ({ svg }) },
      Data: { fromBytes: (bytes) => ({ bytes }) },
      // An A4 page's worth of pixels, so the reader's aspect maths runs.
      Image: {
        MakeImageFromEncoded: (data) => ({ data, width: () => 1000, height: () => 1414 }),
      },
    },
  };
});
