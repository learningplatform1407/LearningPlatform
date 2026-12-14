import type { AppNotification } from "@lp/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { getBrowserApiClient } from "@/lib/api-client.browser";

export const NOTIFICATIONS_KEY = ["notifications"] as const;

// The bell has no push channel yet: it asks again every minute, and when the
// window regains focus (react-query's default).
const REFRESH_MS = 60_000;

export function useNotifications() {
  return useQuery({
    queryKey: NOTIFICATIONS_KEY,
    queryFn: () => getBrowserApiClient().listNotifications(),
    refetchInterval: REFRESH_MS,
  });
}

function removeFromCache(queryClient: QueryClient, keep: (item: AppNotification) => boolean) {
  queryClient.setQueryData<AppNotification[]>(NOTIFICATIONS_KEY, (items) => items?.filter(keep));
}

/** Closes a notification, taking it off the bell at once. */
export function useDismissNotification() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => getBrowserApiClient().dismissNotification(id),
    onMutate: (id) => removeFromCache(queryClient, (item) => item.id !== id),
    onError: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
}

/** Closes today's question in the bell when it's opened some other way --
 * from the Learn rail or card -- since opening it is what the notification
 * was asking for. */
export function dismissDailyNotification(queryClient: QueryClient, forDate: string) {
  const items = queryClient.getQueryData<AppNotification[]>(NOTIFICATIONS_KEY) ?? [];
  for (const item of items) {
    if (item.kind === "daily_question" && item.for_date === forDate) {
      removeFromCache(queryClient, (other) => other.id !== item.id);
      void getBrowserApiClient()
        .dismissNotification(item.id)
        .catch(() => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }));
    }
  }
}
