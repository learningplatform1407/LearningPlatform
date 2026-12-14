import type { AppNotification } from "@lp/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { getApiClient } from "@/lib/api-client";

/** The bell's data: the mobile half of apps/web/src/lib/notifications.ts. */

export const NOTIFICATIONS_KEY = ["notifications"] as const;

// No push channel yet: the bell asks again every minute.
const REFRESH_MS = 60_000;

export function useNotifications() {
  return useQuery({
    queryKey: NOTIFICATIONS_KEY,
    queryFn: () => getApiClient().listNotifications(),
    refetchInterval: REFRESH_MS,
  });
}

function removeFromCache(queryClient: QueryClient, keep: (item: AppNotification) => boolean) {
  queryClient.setQueryData<AppNotification[]>(NOTIFICATIONS_KEY, (items) => items?.filter(keep));
}

export function useDismissNotification() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => getApiClient().dismissNotification(id),
    onMutate: (id) => removeFromCache(queryClient, (item) => item.id !== id),
    onError: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
}

/** Closes today's question in the bell when it's opened from the Learn card,
 * since opening it is what the notification was asking for. */
export function dismissDailyNotification(queryClient: QueryClient, forDate: string) {
  const items = queryClient.getQueryData<AppNotification[]>(NOTIFICATIONS_KEY) ?? [];
  for (const item of items) {
    if (item.kind === "daily_question" && item.for_date === forDate) {
      removeFromCache(queryClient, (other) => other.id !== item.id);
      void getApiClient()
        .dismissNotification(item.id)
        .catch(() => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }));
    }
  }
}
