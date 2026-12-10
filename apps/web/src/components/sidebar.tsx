"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { APP_NAME, type MessageKey } from "@lp/ui";
import { useState, type ComponentType } from "react";

import { Dot } from "@/components/dot";
import {
  BookIcon,
  CloseIcon,
  ExamIcon,
  FeedIcon,
  MapIcon,
  MenuIcon,
  MoonIcon,
  SparkleIcon,
  SunIcon,
  UserIcon,
  WrenchIcon,
} from "@/components/icons";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { usePendingChallengeCount } from "@/lib/challenges";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { useDismissableOverlay } from "@/lib/use-dismissable-overlay";

type NavItem = { href: string; label: MessageKey; Icon: ComponentType<{ size?: number }> };

// Question Bank has no entry of its own here — it's reached from inside
// Learn (its card on /learn, and the per-lesson tab), the same way Review
// and Flashcards are. Promoting it to a top-level item would say it's a
// peer of Learn rather than part of it.
const NAV_ITEMS: readonly NavItem[] = [
  { href: "/learn", label: "nav.learn", Icon: BookIcon },
  { href: "/exams", label: "nav.exams", Icon: ExamIcon },
  { href: "/assistant", label: "nav.assistant", Icon: SparkleIcon },
  { href: "/plan", label: "nav.plan", Icon: MapIcon },
  { href: "/feed", label: "nav.feed", Icon: FeedIcon },
];

const PROFILE_ITEM: NavItem = { href: "/profile", label: "nav.profile", Icon: UserIcon };

// A directory of the content tools: the two bulk importers,
// question-of-the-day, and library authoring itself -- which is web-only,
// with no counterpart on the phone. See docs/architecture/README.md.
const ADMIN_ITEM: NavItem = { href: "/admin", label: "nav.admin", Icon: WrenchIcon };

// A lesson owns the whole screen in the redesign: its left edge belongs to
// the tool notch and table of contents, and it carries its own way back.
export const LESSON_ROUTE =
  /^\/learn\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function Sidebar() {
  const { t } = useI18n();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const me = useQuery({ queryKey: ["me"], queryFn: () => getBrowserApiClient().getMe() });
  const isAdmin = me.data?.role === "admin";

  // Closing the drawer on navigation is state adjustment during render
  // (the same pattern settings/profile/page.tsx's `syncedFrom` uses), not an
  // effect -- an effect reacting to `pathname` would set state one render
  // after the route actually changed, flashing the drawer open over the new
  // page for a frame.
  const [previousPathname, setPreviousPathname] = useState(pathname);
  if (pathname !== previousPathname) {
    setPreviousPathname(pathname);
    setMobileOpen(false);
  }

  useDismissableOverlay(mobileOpen, () => setMobileOpen(false));

  if (LESSON_ROUTE.test(pathname)) return null;

  return (
    <>
      {/* Below `md` the sidebar would eat most of a phone's width, so it
          becomes a menu dot and an off-canvas drawer -- the breakpoint the
          mobile app itself switches on (apps/mobile/src/app/(app)/_layout.tsx). */}
      <div className="sticky top-[env(safe-area-inset-top,0px)] z-10 flex h-14 shrink-0 items-center bg-background px-md md:hidden">
        <Dot size="sm" aria-label={t("nav.openMenu")} onClick={() => setMobileOpen(true)}>
          <MenuIcon />
        </Dot>
        <AppName className="ml-sm" />
      </div>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div
            className="absolute inset-0 bg-scrim/60"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <nav
            aria-label={t("nav.mobileMenu")}
            className="absolute top-0 left-0 flex h-full w-[280px] max-w-[85vw] animate-[drawer-in-left_0.25s_ease] motion-reduce:animate-none flex-col overflow-y-auto border-r border-border bg-background pt-[calc(22px+env(safe-area-inset-top,0px))] pr-3 pb-[22px] pl-3.5"
          >
            <div className="mb-3 flex items-center justify-between pl-1.5">
              <AppName />
              <Dot size="xs" aria-label={t("nav.closeMenu")} onClick={() => setMobileOpen(false)}>
                <CloseIcon size={16} />
              </Dot>
            </div>

            <NavList collapsed={false} isAdmin={isAdmin} pathname={pathname} />
          </nav>
        </div>
      )}

      {/* The padding is in the transition with the width, and the rows keep
          their icons hard against the leading edge (NavLink): collapsing used
          to drop every label and centre every icon on the spot, so the icons
          jumped to the middle of a sidebar that was still full width and then
          the width caught up behind them. Collapsed, `px-3` plus the rows'
          own `px-2` leaves an 18px icon centred in the 60px rail, which is
          what `justify-center` was for. */}
      <nav
        aria-label={t("nav.main")}
        className={`sticky top-0 hidden h-screen shrink-0 flex-col overflow-y-auto border-r border-border bg-background py-[22px] transition-[width,padding] duration-[250ms] motion-reduce:transition-none md:flex ${
          collapsed ? "w-[3.75rem] px-3" : "w-[15rem] pr-3 pl-3.5"
        }`}
      >
        <div
          className={`mb-3 flex items-center gap-xs ${collapsed ? "justify-center" : "justify-between pl-1.5"}`}
        >
          {/* Collapsed, the rail is too narrow for the name; the tab title still carries it. */}
          {!collapsed && <AppName />}
          <button
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar")}
            className="flex h-[31px] w-[31px] shrink-0 items-center justify-center rounded-sm text-[22px] leading-none font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {collapsed ? "›" : "‹"}
          </button>
        </div>

        <NavList collapsed={collapsed} isAdmin={isAdmin} pathname={pathname} />
      </nav>
    </>
  );
}

/** The platform's name at the top of the menu, leading home. */
function AppName({ className = "" }: { className?: string }) {
  return (
    <Link
      href="/learn"
      className={`truncate text-[17px] font-extrabold tracking-tight text-foreground hover:text-accent ${className}`}
    >
      {APP_NAME}
    </Link>
  );
}

// Shared by the desktop sidebar and the mobile drawer -- both show the same
// items, differing only in whether the icon-only collapsed treatment applies
// (never on mobile, where there's no space constraint forcing it).
function NavList({
  collapsed,
  isAdmin,
  pathname,
}: {
  collapsed: boolean;
  isAdmin: boolean;
  pathname: string;
}) {
  const pendingChallenges = usePendingChallengeCount();
  return (
    <>
      <ul className="flex flex-col gap-0.5">
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            collapsed={collapsed}
            active={pathname.startsWith(item.href)}
            badge={item.href === "/exams" ? pendingChallenges : 0}
          />
        ))}
        {/* Appended conditionally rather than added to NAV_ITEMS, which is
            the list every learner sees. /admin is the one exception to the
            comment above: it is not part of Learn, it is a directory of the
            content tools, and it only exists for admins. */}
        {isAdmin && (
          <NavLink
            item={ADMIN_ITEM}
            collapsed={collapsed}
            active={pathname.startsWith(ADMIN_ITEM.href)}
          />
        )}
      </ul>

      <div className="mt-auto flex flex-col gap-0.5 border-t border-border pt-3">
        <ul>
          <NavLink
            item={PROFILE_ITEM}
            collapsed={collapsed}
            active={pathname.startsWith(PROFILE_ITEM.href) || pathname.startsWith("/settings")}
          />
        </ul>
        <ThemeToggle collapsed={collapsed} />
      </div>
    </>
  );
}

const ITEM_CLASSES =
  "flex h-9 w-full items-center gap-2.5 overflow-hidden rounded-sm px-2 text-toc leading-[1.3] font-semibold whitespace-nowrap transition-colors";

function NavLink({
  item,
  collapsed,
  active,
  badge = 0,
}: {
  item: NavItem;
  collapsed: boolean;
  active: boolean;
  /** A count asking for attention (challenges waiting for you). */
  badge?: number;
}) {
  const { t } = useI18n();
  const { Icon } = item;
  const label =
    badge > 0 ? t("nav.withPending", { label: t(item.label), count: badge }) : t(item.label);
  return (
    <li>
      <Link
        href={item.href}
        title={collapsed ? label : undefined}
        aria-label={collapsed || badge > 0 ? label : undefined}
        aria-current={active ? "page" : undefined}
        className={`${ITEM_CLASSES} ${
          active
            ? "bg-muted font-extrabold text-foreground"
            : "text-muted-foreground hover:bg-muted hover:text-foreground"
        }`}
      >
        <span className="relative flex shrink-0">
          <Icon />
          {badge > 0 && collapsed && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent"
            />
          )}
        </span>
        {/* Still mounted when collapsed, at zero width: it fades as the rail
            narrows and is clipped by the row's `overflow-hidden`, instead of
            disappearing a quarter of a second before the rail does. */}
        <span
          aria-hidden={collapsed}
          className={`flex min-w-0 flex-1 items-center gap-2 transition-opacity duration-150 motion-reduce:transition-none ${
            collapsed ? "opacity-0" : "opacity-100"
          }`}
        >
          {t(item.label)}
          {badge > 0 && (
            // The count is already in the link's own aria-label, so the pill
            // is decoration whether the rail is open or shut.
            <span
              aria-hidden="true"
              className="ml-auto rounded-full bg-accent px-1.5 text-xs leading-5 font-bold text-background tabular-nums"
            >
              {badge}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}

/** The design's moon dot, as a nav row. Saves to the user's settings, so
 * the choice follows them to other devices (and the Appearance page). */
function ThemeToggle({ collapsed }: { collapsed: boolean }) {
  const { t } = useI18n();
  const { resolved, setPreference } = useTheme();
  const next = resolved === "dark" ? "light" : "dark";
  const label = next === "dark" ? t("nav.darkTheme") : t("nav.lightTheme");
  return (
    <button
      type="button"
      onClick={() => setPreference(next, { persist: true })}
      aria-label={collapsed ? label : undefined}
      title={collapsed ? label : undefined}
      className={`${ITEM_CLASSES} text-muted-foreground hover:bg-muted hover:text-foreground`}
    >
      <span className="flex shrink-0">{next === "dark" ? <MoonIcon /> : <SunIcon />}</span>
      <span
        aria-hidden={collapsed}
        className={`min-w-0 flex-1 text-left transition-opacity duration-150 motion-reduce:transition-none ${
          collapsed ? "opacity-0" : "opacity-100"
        }`}
      >
        {label}
      </span>
    </button>
  );
}
