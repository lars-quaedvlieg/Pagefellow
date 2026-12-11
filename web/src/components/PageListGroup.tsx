import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { PageLink as PageRef } from "@/api";
import { SHORT_NAME } from "@/brand";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { useStoredFlag } from "@/hooks/use-stored-flag";
import { PageLink } from "@/router";
import { PageIcon } from "@/components/PageIcon";

interface Props {
  id: string; // remembers per browser whether it's open
  label: string;
  icon: LucideIcon;
  pages: PageRef[];
  current: string;
  action?: (page: PageRef) => ReactNode; // beside each page (Unstar)
}

/** A short list of pages above the tree (Starred, Recent), opened and closed by its heading. */
export function PageListGroup({ id, label, icon: Icon, pages, current, action }: Props) {
  const [open, setOpen] = useStoredFlag(`${SHORT_NAME}.sidebar.${id}`, true);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="group/collapsible">
      <SidebarGroup className="pb-0">
        <SidebarGroupLabel asChild>
          <CollapsibleTrigger className="w-full hover:bg-sidebar-accent hover:text-sidebar-accent-foreground">
            {label}
            <ChevronRight className="ml-auto transition-transform group-data-[state=open]/collapsible:rotate-90" />
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        <CollapsibleContent>
          <SidebarGroupContent>
            <SidebarMenu aria-label={label}>
              {pages.map((page) => (
                <SidebarMenuItem key={page.path}>
                  <SidebarMenuButton asChild size="sm" isActive={page.path === current}>
                    <PageLink to={page.path}>
                      <PageIcon icon={page.icon} fallback={<Icon />} />
                      <span>{page.title}</span>
                    </PageLink>
                  </SidebarMenuButton>
                  {action?.(page)}
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}
