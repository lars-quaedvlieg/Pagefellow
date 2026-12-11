import { describe, expect, test } from "vitest";
import { AlgorithmError, captioned, inline, parseAlgorithm, type Inline, type Line } from "./algorithm";

/** Pieces as text: keywords **bold**, math $…$, styles _…_, calls Name(args). */
function plain(pieces: Inline[]): string {
  return pieces
    .map((p) => {
      switch (p.kind) {
        case "text":
          return p.text;
        case "keyword":
          return `**${p.text}**`;
        case "math":
          return `$${p.tex}$`;
        case "style":
          return `_${plain(p.content)}_`;
        case "call":
          return `${plain(p.name)}(${plain(p.args)})`;
      }
    })
    .join("");
}

/** Each line as `number: <indent>content ▷ comment`. */
const shown = (lines: Line[]) =>
  lines.map((l) => `${l.number ?? "-"}: ${"  ".repeat(l.depth)}${plain(l.content)}${l.comment ? ` ▷ ${plain(l.comment)}` : ""}`);

describe("algorithms as LaTeX's algpseudocode writes them", () => {
  test("statements, nesting, numbers and comments", () => {
    const { caption, lines } = parseAlgorithm(String.raw`
\caption{Damped self-play}
\Require a policy $\pi_0$
\For{$t = 1, \dots, T$} \Comment{$T \approx 42{,}000$}
  \State $\alpha_t \gets 0.05\, t^{-0.3}$
  \If{$|\delta| \ge 0.01$}
    \State keep the move
  \ElsIf{$t > 1$}
    \State skip it
  \Else
    \State \Return $\bot$
  \EndIf
\EndFor
\State \Return $\bar\theta$`);
    expect(plain(caption!)).toBe("Damped self-play");
    expect(shown(lines)).toEqual([
      "-: **Require:** a policy $\\pi_0$",
      "1: **for** $t = 1, \\dots, T$ **do** ▷ $T \\approx 42{,}000$",
      "2:   $\\alpha_t \\gets 0.05\\, t^{-0.3}$",
      "3:   **if** $|\\delta| \\ge 0.01$ **then**",
      "4:     keep the move",
      "5:   **else if** $t > 1$ **then**",
      "6:     skip it",
      "7:   **else**",
      "8:     **return** $\\bot$",
      "9:   **end if**",
      "10: **end for**",
      "11: **return** $\\bar\\theta$",
    ]);
  });

  test("line breaks don't matter: a command starts a line, text joins the line before", () => {
    const { lines } = parseAlgorithm("\\State play 202 moves\n  in every game \\State $x \\gets 1$");
    expect(shown(lines)).toEqual(["1: play 202 moves in every game", "2: $x \\gets 1$"]);
  });

  test("functions, loops, repeat … until, and \\Statex", () => {
    const { lines } = parseAlgorithm(String.raw`
\Function{Search}{$x$}
  \Repeat
    \State \Call{Rollout}{$x, h_k$}
  \Until{$k = K$}
  \Statex
  \While{true} \Loop \State wait \EndLoop \EndWhile
\EndFunction`);
    expect(shown(lines)).toEqual([
      "1: **function** Search($x$)",
      "2:   **repeat**",
      "3:     Rollout($x, h_k$)",
      "4:   **until** $k = K$",
      "-:   ",
      "5:   **while** true **do**",
      "6:     **loop**",
      "7:       wait",
      "8:     **end loop**",
      "9:   **end while**",
      "10: **end function**",
    ]);
  });

  test("noend leaves out the end lines, as algpseudocode's option does", () => {
    const { lines } = parseAlgorithm("\\For{$i$}\\State a\\EndFor\\Repeat\\State b\\Until{done}", { noEnd: true });
    expect(shown(lines)).toEqual(["1: **for** $i$ **do**", "2:   a", "3: **repeat**", "4:   b", "5: **until** done"]);
  });

  test("an algorithm pasted from a paper: environments, labels, % comments and algorithmic's capitals", () => {
    const { caption, lines } = parseAlgorithm(String.raw`\begin{algorithm}
\caption{Euclid's algorithm}\label{euclid}
\begin{algorithmic}[1]
\REQUIRE $a, b$ % the inputs
\WHILE{$b \neq 0$}
  \STATE $(a, b) \gets (b, a \bmod b)$ \COMMENT{50\% of the work}
\ENDWHILE
\RETURN $a$
\end{algorithmic}
\end{algorithm}`);
    expect(plain(caption!)).toBe("Euclid's algorithm");
    expect(shown(lines)).toEqual([
      "-: **Require:** $a, b$",
      "1: **while** $b \\neq 0$ **do**",
      "2:   $(a, b) \\gets (b, a \\bmod b)$ ▷ 50% of the work",
      "3: **end while**",
      "4: **return** $a$",
    ]);
  });

  test("blocks that don't close, or close the wrong thing, are errors that say where", () => {
    const error = (source: string) => {
      try {
        parseAlgorithm(source);
      } catch (e) {
        if (e instanceof AlgorithmError) return e.message;
      }
      return null;
    };
    expect(error("\\For{$i$}\n\\State a")).toBe("The \\For on line 1 is never closed: add \\EndFor.");
    expect(error("\\For{$i$}\n\\If{a}\n\\EndFor")).toBe("\\EndFor on line 3 doesn't close the \\If on line 2: that needs \\EndIf first.");
    expect(error("\\State a\n\\EndIf")).toBe("\\EndIf on line 2 closes nothing: no block is open.");
    expect(error("\\Else")).toBe("\\Else on line 1 is outside an \\If.");
    expect(error("\\State $x")).toBe("The $ on line 1 is never closed.");
    expect(error("\\For{$i$")).toBe("The { on line 1 is never closed.");
    expect(error("\\For $i$")).toBe("\\For on line 1 needs {…} after it.");
  });
});

describe("inline LaTeX", () => {
  test("styles, keywords, escapes and LaTeX's quotes and dashes", () => {
    expect(plain(inline("\\textbf{bold}, \\emph{em} and \\texttt{x}: \\True\\ or \\FALSE, 5\\%~off \\{a\\} -- ``q''"))).toBe(
      "_bold_, _em_ and _x_: **true** or **false**, 5%\u00a0off {a} – “q”",
    );
  });

  test("white space is one space; unknown commands show as written", () => {
    expect(plain(inline("a   b\n  c \\foo"))).toBe("a b c \\foo");
  });

  test("math in $…$, $$…$$ and \\(…\\), with escaped dollars outside it", () => {
    expect(plain(inline(String.raw`cost \$5, $x$, $$y$$ and \(z\)`))).toBe("cost $5, $x$, $y$ and $z$");
  });
});

test("captioned: whether an algorithm is numbered", () => {
  expect(captioned("\\caption{A}\n\\State a")).toBe(true);
  expect(captioned("\\State a")).toBe(false);
  expect(captioned("% \\caption{commented out}\n\\State a")).toBe(false);
});
