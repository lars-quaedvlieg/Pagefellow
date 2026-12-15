import type { Thread } from "@/api";
import { asksAgent } from "@/agents/asking";
import { SteerNote } from "@/agents/Steer";
import { choiceAt } from "@/agents/thread-runs";
import type { Comments } from "@/comments/use-comments";
import { BranchFrom } from "./BranchParts";
import { CommentBox } from "./CommentBox";
import type { Branch } from "./use-branch";

interface Props {
  thread: Thread;
  branch: Branch; // the one shown: where the reply goes
  comments: Comments;
  canAsk: boolean; // may ask @agent here
  onSent?: () => void;
}

/**
 * Replying in a thread. A reply that starts a new branch says so above the box, before it's sent; so does
 * one asking @agent that reaches the agent at work on the ask above.
 */
export function ReplyBox({ thread, branch, comments, canAsk, onSent }: Props) {
  const asked = branch.parentOf(true); // what an ask follows
  return (
    <CommentBox
      label="Reply"
      submitLabel="Reply"
      canAsk={canAsk}
      thread={asked ? choiceAt(thread, asked) : null}
      steers={!branch.from && !!branch.steering}
      above={(asks) =>
        branch.from ? (
          <BranchFrom comment={branch.from} onCancel={() => branch.branchFrom(null)} />
        ) : asks && branch.steering ? (
          <SteerNote ask={branch.steering.ask} onApart={branch.steering.apart} />
        ) : (
          asks &&
          branch.beside && (
            <BranchFrom
              comment={branch.beside.after}
              why="The agent is still answering here. This question runs beside it."
              onCancel={branch.beside.atEnd}
            />
          )
        )
      }
      onSubmit={async (body, agent) => {
        const made = await comments.reply(thread.id, body, agent, branch.parentOf(canAsk && asksAgent(body)));
        if (!made) return false;
        branch.followed(made);
        onSent?.();
        return true;
      }}
    />
  );
}
