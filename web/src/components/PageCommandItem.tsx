import { FileText, Folder as FolderIcon } from "lucide-react";
import type { PageLink } from "@/api";
import { PageIcon } from "@/components/PageIcon";
import { CommandItem } from "@/components/ui/command";

interface Props {
  page: PageLink;
  folders: string[]; // the titles of those it's in
  hasPages: boolean; // it shows as a folder
  onSelect: () => void;
}

/** A page in a palette to pick one from, found by its title or its address. */
export function PageCommandItem({ page, folders, hasPages, onSelect }: Props) {
  return (
    <CommandItem value={`${page.title} ${page.path}`} onSelect={onSelect}>
      <PageIcon icon={page.icon} fallback={hasPages ? <FolderIcon /> : <FileText />} />
      <span>{page.title}</span>
      {folders.length > 0 && <span className="ml-auto truncate text-xs text-muted-foreground">{folders.join(" / ")}</span>}
    </CommandItem>
  );
}
