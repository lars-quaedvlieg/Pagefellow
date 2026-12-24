// Someone else's words in the person's comment (shared from another app, a file's name): an `@agent` there is no ask, and
// an agent has the whole machine. Pagefellow leaves out code before it looks for one (`runs.mentions_agent`), so words
// around some code can come together as `@agent`: every `@` is written `\@`, not only those with "agent" right after.

const LINKS = /(https?:\/\/\S+)/i;

/** A web address that asks nobody, and leads where it did: no backtick to start code, and no `@agent` in it. */
export const address = (link: string) => link.replaceAll("`", "%60").replace(/@(?=agent\b)/gi, "%40");

/** Words that ask nobody. An address among them stays one (`\@` in it would lead elsewhere). */
export const askingNobody = (words: string) =>
  words
    .split(LINKS)
    .map((part, i) => (i % 2 ? address(part) : part.replaceAll("@", "\\@")))
    .join("");
