import { APP_NAME } from "../../../brand";
import { plural } from "../../plural";

export const common = {
  appName: APP_NAME,
  appDescription: "Cross-platform learning and study application.",
  loading: "Loading...",
  save: "Save",
  saving: "Saving...",
  saved: "Saved.",
  cancel: "Cancel",
  close: "Close",
  delete: "Delete",
  deleting: "Deleting...",
  back: "Back",
  closeNamed: "Close {name}",
  comingSoonKicker: "Coming soon",
  comingSoon: "Coming soon.",
  failedToSave: "Failed to save: {message}",
  failedToLoadSettings: "Failed to load settings: {message}",
  days: plural({ one: "{count} day", other: "{count} days" }),
  failedToLoadProfile: "Failed to load profile: {message}",
};
