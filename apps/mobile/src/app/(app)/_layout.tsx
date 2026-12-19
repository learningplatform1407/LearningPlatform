import { Drawer, DrawerContentScrollView, DrawerItem } from "expo-router/drawer";
import { Tabs } from "expo-router/tabs";
import { usePathname } from "expo-router";
import { APP_NAME } from "@lp/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { bellClearance } from "@/lib/bell-space";
import { usePendingChallengeCount } from "@/lib/challenges";
import { DailyQuestionProvider } from "@/lib/daily-question-overlay";
import { useI18n } from "@/lib/i18n";
import { NotificationBell } from "@/lib/notifications";
import { fontSizes, fontWeights, radii, spacing } from "@/lib/theme";

import type { DrawerContentComponentProps } from "expo-router/drawer";
import { ChevronLeftIcon, ChevronRightIcon } from "@/lib/ui/icons";
import { useIsTablet } from "@/lib/ui/layout";
import { HIDDEN_TAB_ROUTES, NAV_ICONS, NotchTabBar } from "@/lib/ui/notch-tab-bar";
import { makeStyles, useThemeColors } from "@/lib/theme-context";

/** Expanded, and the icon rail it collapses to -- the web sidebar's two
 * widths (`w-[15rem]` and `w-[3.75rem]`). */
const DRAWER_WIDTH = 240;
const DRAWER_RAIL_WIDTH = 60;

type AppDrawerContentProps = DrawerContentComponentProps & {
  collapsed: boolean;
  onToggle: () => void;
};

function AppDrawerContent({
  state,
  navigation,
  descriptors,
  collapsed,
  onToggle,
}: AppDrawerContentProps) {
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const activeKey = state.routes[state.index]?.key;
  // "settings" and "question-bank" are registered with
  // options={{ href: null }} for parity with the Tabs branch, but Expo
  // Router's href:null hiding only affects the default tab-bar/drawer
  // renderers — since this is a custom drawerContent, they're filtered out
  // here directly instead. "settings" is reachable only via router.push
  // from the Profile screen; "question-bank" only from inside Learn.
  // "index" joins them: it exists only to redirect `/` to Learn, so it is a
  // route rather than a place, and would otherwise show up as a nameless
  // drawer item above Learn.
  const visibleRoutes = state.routes.filter((route) => !HIDDEN_TAB_ROUTES.has(route.name));
  const profileIndex = visibleRoutes.findIndex((route) => route.name === "profile");
  const topRoutes = visibleRoutes.filter((_, index) => index !== profileIndex);
  const profileRoute = profileIndex >= 0 ? visibleRoutes[profileIndex] : undefined;

  const renderItem = (route: (typeof state.routes)[number], isProfile: boolean) => {
    const drawerLabel = descriptors[route.key]?.options.drawerLabel;
    const label = typeof drawerLabel === "string" ? drawerLabel : route.name;
    const Icon = NAV_ICONS[route.name];
    const focused = activeKey === route.key;

    // The rail draws its own rows rather than collapsing a `DrawerItem`.
    // That component's row pads 16 before the icon and 24 after it, around an
    // icon it always asks for at 24 -- 64pt of content in a 60pt rail. Its
    // container clips (`overflow: "hidden"`), so the icon lost 4pt off its
    // right edge and sat 4pt left of the middle of its own highlight, the
    // highlight being the full width of the rail. None of that is reachable
    // from out here: `style` lands on the container, and the row's padding is
    // private to the component. (8f1985f put this at "two points, not worth
    // fighting the library over", having assumed the padding was 16 on both
    // sides. It is 16 and 24, and it was worth fighting.)
    if (collapsed) {
      return (
        <View key={route.key} style={isProfile ? styles.railProfileGroup : undefined}>
          <Pressable
            onPress={() => navigation.navigate(route.name)}
            accessibilityRole="button"
            // The name is still what a screen reader hears, as it was when
            // the label was rendered as nothing.
            accessibilityLabel={label}
            accessibilityState={{ selected: focused }}
            style={({ pressed }) => [
              styles.railItem,
              focused && styles.railItemFocused,
              pressed && styles.railItemPressed,
            ]}
          >
            {Icon ? <Icon color={colors.foreground} size={24} /> : null}
          </Pressable>
        </View>
      );
    }

    return (
      <DrawerItem
        key={route.key}
        label={label}
        accessibilityLabel={label}
        // The drawer's tint is a ColorValue, which is nullable; our icons take
        // a colour string. Both tints below are the same one anyway.
        icon={({ color, size }) =>
          Icon ? (
            <Icon color={typeof color === "string" ? color : colors.foreground} size={size} />
          ) : null
        }
        focused={focused}
        activeTintColor={colors.foreground}
        inactiveTintColor={colors.foreground}
        activeBackgroundColor={colors.muted}
        labelStyle={focused ? styles.drawerItemLabelActive : styles.drawerItemLabel}
        onPress={() => navigation.navigate(route.name)}
        style={isProfile ? styles.profileItem : undefined}
      />
    );
  };

  return (
    <DrawerContentScrollView contentContainerStyle={styles.drawerContent}>
      <View style={[styles.header, collapsed && styles.headerCollapsed]}>
        {/* Collapsed, the rail is too narrow for the name; the screen's own
            title still carries it. */}
        {collapsed ? null : (
          <Text style={styles.appName} accessibilityRole="header" numberOfLines={1}>
            {APP_NAME}
          </Text>
        )}
        <Pressable
          onPress={onToggle}
          accessibilityRole="button"
          accessibilityLabel={collapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar")}
          accessibilityState={{ expanded: !collapsed }}
          hitSlop={6}
          style={({ pressed }) => [styles.toggle, pressed && styles.togglePressed]}
        >
          {collapsed ? (
            <ChevronRightIcon color={colors.mutedForeground} />
          ) : (
            <ChevronLeftIcon color={colors.mutedForeground} />
          )}
        </Pressable>
      </View>
      {topRoutes.map((route) => renderItem(route, false))}
      <View style={styles.spacer} />
      {profileRoute ? renderItem(profileRoute, true) : null}
    </DrawerContentScrollView>
  );
}

const useStyles = makeStyles((colors) => ({
  drawerContent: {
    flexGrow: 1,
    paddingVertical: spacing.md,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.xs,
  },
  // Nothing but the toggle, so it sits in the middle of the rail rather than
  // against the edge the name had pushed it to.
  headerCollapsed: {
    justifyContent: "center",
    paddingHorizontal: spacing.xs,
  },
  appName: {
    flexShrink: 1,
    fontSize: fontSizes.lg,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
    letterSpacing: -0.3,
  },
  toggle: {
    width: 31,
    height: 31,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.sm,
  },
  togglePressed: {
    backgroundColor: colors.muted,
  },
  spacer: {
    flexGrow: 1,
  },
  // A square in the middle of the 60pt rail with the icon centred in it, so
  // the highlight is centred on the icon rather than on a row whose padding
  // pushed the icon off to one side of it.
  railItem: {
    height: 44,
    marginHorizontal: (DRAWER_RAIL_WIDTH - 44) / 2,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.full,
  },
  railItemFocused: {
    backgroundColor: colors.muted,
  },
  railItemPressed: {
    backgroundColor: colors.muted,
  },
  // Profile sits under the same line it sits under when the drawer is open --
  // drawn across the rail rather than on the row, which is a circle here.
  railProfileGroup: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
  },
  drawerItemLabel: {
    fontSize: 14.5,
    fontWeight: fontWeights.semibold,
  },
  drawerItemLabelActive: {
    fontSize: 14.5,
    fontWeight: fontWeights.extrabold,
  },
  profileItem: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    marginTop: spacing.sm,
  },
}));

export default function AppLayout() {
  return (
    <DailyQuestionProvider>
      <AppNavigator />
      <NotificationBell />
    </DailyQuestionProvider>
  );
}

function AppNavigator() {
  const { t } = useI18n();
  const pendingChallenges = usePendingChallengeCount();
  const examsLabel =
    pendingChallenges > 0
      ? t("nav.withPending", { label: t("nav.exams"), count: pendingChallenges })
      : t("nav.exams");
  const colors = useThemeColors();
  const isTablet = useIsTablet();
  // Every screen starts below the bell in the top-right corner, so nothing
  // a screen puts in its own top corner ends up under it (lib/bell-space.ts).
  const sceneStyle = {
    backgroundColor: colors.background,
    paddingTop: bellClearance(usePathname()),
  };
  // Not persisted, as on web: the sidebar opens expanded every launch. A
  // remembered rail is a menu that has gone missing to anyone who does not
  // recall collapsing it.
  const [collapsed, setCollapsed] = useState(false);

  if (isTablet) {
    return (
      <Drawer
        drawerContent={(props) => (
          <AppDrawerContent
            {...props}
            collapsed={collapsed}
            onToggle={() => setCollapsed((value) => !value)}
          />
        )}
        screenOptions={{
          headerShown: false,
          // Still permanent when collapsed: the rail is a narrower column, not
          // a drawer that has gone away, so every section stays one tap off
          // and nothing slides over the page being read.
          drawerType: "permanent",
          drawerStyle: {
            width: collapsed ? DRAWER_RAIL_WIDTH : DRAWER_WIDTH,
            backgroundColor: colors.background,
            borderRightColor: colors.border,
          },
          sceneStyle,
        }}
      >
        {/* Answers `/` and redirects to Learn; AppDrawerContent filters it
            out of the visible items. */}
        <Drawer.Screen name="index" />
        <Drawer.Screen name="learn" options={{ drawerLabel: t("nav.learn") }} />
        <Drawer.Screen name="exams" options={{ drawerLabel: examsLabel }} />
        <Drawer.Screen name="assistant" options={{ drawerLabel: t("nav.assistant") }} />
        <Drawer.Screen name="plan" options={{ drawerLabel: t("nav.plan") }} />
        <Drawer.Screen name="feed" options={{ drawerLabel: t("nav.feed") }} />
        <Drawer.Screen name="profile" options={{ drawerLabel: t("nav.profile") }} />
        {/* No `href: null` here — Drawer's options type doesn't support it, and
            AppDrawerContent above already filters "settings" and
            "question-bank" out by name. */}
        <Drawer.Screen name="settings" />
        <Drawer.Screen name="question-bank" />
      </Drawer>
    );
  }

  return (
    <Tabs
      tabBar={(props) => <NotchTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle,
      }}
    >
      {/* Answers `/` and redirects to Learn — not a tab of its own. */}
      <Tabs.Screen name="index" options={{ href: null }} />
      <Tabs.Screen name="learn" options={{ title: t("nav.learn") }} />
      <Tabs.Screen
        name="exams"
        options={{
          title: t("nav.exams"),
          tabBarBadge: pendingChallenges || undefined,
          tabBarAccessibilityLabel: examsLabel,
        }}
      />
      <Tabs.Screen name="assistant" options={{ title: t("nav.assistant") }} />
      <Tabs.Screen name="plan" options={{ title: t("nav.plan") }} />
      <Tabs.Screen name="feed" options={{ title: t("nav.feed") }} />
      <Tabs.Screen name="profile" options={{ title: t("nav.profile") }} />
      {/* Settings (from Profile) and the Question Bank (from Learn) are real
          tabs without a button: NotchTabBar leaves them out by name. Not
          `href: null` -- since Expo Router 58 that hides the route itself,
          and navigating to a hidden tab redirects to the first one, so both
          screens were unreachable on a phone. */}
      <Tabs.Screen name="settings" options={{ title: t("nav.settings") }} />
      <Tabs.Screen name="question-bank" options={{ title: t("nav.questionBank") }} />
    </Tabs>
  );
}
