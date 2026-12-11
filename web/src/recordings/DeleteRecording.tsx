import { Trash2 } from "lucide-react";
import { useState } from "react";
import { deleteRecording, NotFound, problemOf } from "@/api";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { idOf } from "./recording-id";

/** A recording's own button: its sound goes for good (it isn't in the page's history), the text stays. */
export function DeleteRecording({ src }: { src: string }) {
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = async () => {
    try {
      await deleteRecording(idOf(src));
      setOpen(false); // Pagefellow takes the player off the page
    } catch (error) {
      setProblem(error instanceof NotFound ? "It's deleted already: you can take the player off the page." : problemOf(error));
    }
  };
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        onClick={() => setOpen(true)}
        title="Delete the recording"
        aria-label="Delete the recording"
      >
        <Trash2 />
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the recording?</AlertDialogTitle>
            <AlertDialogDescription>The sound goes for good: there's no copy. The text stays on the page.</AlertDialogDescription>
          </AlertDialogHeader>
          {problem && (
            <p role="alert" className="text-sm text-status-critical">
              {problem}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant="destructive" onClick={remove}>
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
