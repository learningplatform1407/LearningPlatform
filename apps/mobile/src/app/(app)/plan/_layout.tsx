import { Stack } from "expo-router";

// One Stack for the Plan subtree (the plan and the wizard that makes one),
// for the same reason as learn/_layout.tsx: without it the tab bar would list
// plan/new as a top-level entry of its own.
export default function PlanLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
