import { Inbox } from "lucide-react";
import { useMemo } from "react";
import { SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { useMe } from "@/me";
import { PageLink } from "@/router";
import { grouped, INBOX } from "./inbox";
import { useInbox } from "./store";

/** How many threads need the person (null until the inbox has loaded). */
function useNeedsYou(): number | null {
  const items = useInbox();
  return useMemo(() => (items ? grouped(items)["needs-you"].length : null), [items]);
}

/** A dot on the sidebar's button while something needs the person: the inbox is in the sidebar. */
export function NeedsYouDot() {
  const { guest } = useMe();
  return guest ? null : <Dot />;
}

function Dot() {
  const count = useNeedsYou();
  if (!count) return null;
  return (
    <span
      role="status"
      aria-label={`${count} in the inbox need you`}
      className="pointer-events-none absolute -top-0.5 right-0.5 size-2 rounded-full bg-primary ring-2 ring-background"
    />
  );
}

/** The inbox's place in the sidebar, with how many threads need the person. */
export function InboxNav({ current }: { current: boolean }) {
  const count = useNeedsYou();
  return (
    <SidebarMenu className="px-2 pt-2">
      <SidebarMenuItem>
        <SidebarMenuButton asChild isActive={current}>
          <PageLink to={INBOX}>
            <Inbox />
            <span>Inbox</span>
          </PageLink>
        </SidebarMenuButton>
        {!!count && (
          <SidebarMenuBadge
            aria-label={`${count} need you`}
            className="rounded-full bg-primary px-1.5 text-primary-foreground peer-data-[active=true]/menu-button:text-primary-foreground"
          >
            {count}
          </SidebarMenuBadge>
        )}
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
