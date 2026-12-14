import { plural } from "../../plural";
import type { Messages } from "../en";

export const notifications: Messages["notifications"] = {
  bell: "Notificări",
  bellWithCount: plural({
    one: "Notificări, {count} nouă",
    few: "Notificări, {count} noi",
    other: "Notificări, {count} noi",
  }),
  empty: "Ești la zi.",
  clearAll: "Șterge tot",
  close: "Închide notificarea",
  someone: "Cineva",
  dailyQuestion: "Întrebarea zilei este disponibilă",
  dailyQuestionAction: "Răspunde",
  challengeReceived: "{name} te-a provocat să-i întreci scorul",
  challengeReceivedAction: "Vezi provocarea",
  newFollower: "{name} a început să te urmărească",
  newFollowerAction: "Vezi profilul",
  announcement: "Anunț nou: {title}",
  announcementAction: "Citește",
  planToday: plural({
    one: "Planul de azi: {count} lecție te așteaptă",
    few: "Planul de azi: {count} lecții te așteaptă",
    other: "Planul de azi: {count} de lecții te așteaptă",
  }),
  planTodayAction: "Deschide planul",
  planReplanned: plural({
    one: "Planul a mutat {count} lecție neterminată în zilele următoare",
    few: "Planul a mutat {count} lecții neterminate în zilele următoare",
    other: "Planul a mutat {count} de lecții neterminate în zilele următoare",
  }),
  planReplannedAction: "Vezi planul",
};
