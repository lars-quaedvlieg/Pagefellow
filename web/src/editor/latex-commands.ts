/**
 * The LaTeX commands offered after `\` in math: the common ones KaTeX draws (a test renders every
 * one). Not all ~900 KaTeX knows: the rare ones would crowd the list, and KaTeX has no public list
 * to take them from. `codemirror-lang-latex` has one, but for whole LaTeX documents (much of it
 * KaTeX can't draw) and under the AGPL.
 *
 * One entry per command, after its `\`: `#` is a field to fill in (Tab goes to the next). A field
 * can carry what the preview shows in it, `mathbb{#R}`; one without shows a, b, c.
 */

/** Text with a null for each field: [`\frac{`, null, `}{`, null, `}`]. */
export type Template = (string | null)[];

/** Used most: these come first among commands that match equally well. */
const COMMON = `
frac sqrt sum prod int lim infty partial nabla cdot times pm leq geq neq approx equiv to in mathbb
mathcal mathbf mathrm text alpha beta gamma delta epsilon theta lambda mu pi sigma phi omega hat bar
vec left( left[ ldots cdots begin{pmatrix} begin{cases} begin{aligned} log exp sin cos
`;

const GREEK = `
alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi
rho varrho sigma varsigma tau upsilon phi varphi chi psi omega
Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega
`;

const SYMBOLS = `
infty partial nabla ell hbar imath jmath Re Im aleph emptyset varnothing forall exists nexists neg
top bot angle triangle prime degree checkmark because therefore
`;

const OPERATORS = `
pm mp times div cdot ast star circ bullet oplus ominus otimes oslash odot cup cap sqcup sqcap vee
wedge setminus dagger ddagger
`;

const RELATIONS = `
leq geq neq le ge ne approx sim simeq cong equiv propto ll gg prec succ preceq succeq subset supset
subseteq supseteq subsetneq supsetneq in notin ni mid nmid parallel perp vdash models coloneqq
`;

const ARROWS = `
to gets rightarrow leftarrow leftrightarrow Rightarrow Leftarrow Leftrightarrow implies impliedby iff
mapsto longmapsto longrightarrow longleftarrow Longrightarrow Longleftarrow uparrow downarrow
Uparrow Downarrow nearrow searrow hookrightarrow hookleftarrow rightleftharpoons leadsto
`;

const BIG_OPERATORS = `
sum prod coprod int iint iiint oint bigcup bigcap bigoplus bigotimes bigvee bigwedge
lim limsup liminf sup inf max min arg det exp log ln lg sin cos tan cot sec csc arcsin arccos arctan
sinh cosh tanh dim ker deg gcd hom Pr
`;

const DOTS_DELIMITERS_SPACING = `
ldots cdots vdots ddots langle rangle lfloor rfloor lceil rceil lvert rvert lVert rVert vert Vert
quad qquad displaystyle
`;

const WITH_ARGUMENTS = String.raw`
frac{#}{#} dfrac{#}{#} tfrac{#}{#} binom{#}{#} sqrt{#x} sqrt[#n]{#x}
hat{#} bar{#} vec{#} dot{#} ddot{#} tilde{#} check{#} breve{#} widehat{#xy} widetilde{#xy}
overline{#xy} underline{#xy} overrightarrow{#AB} overbrace{#xy} underbrace{#xy}
mathbb{#R} mathcal{#L} mathbf{#x} mathrm{#d} mathit{#x} mathsf{#x} mathtt{#x} mathfrak{#g}
mathscr{#F} boldsymbol{#\alpha} operatorname{#rank} text{#text} textbf{#bold}
overset{#a}{#=} underset{#a}{#=} stackrel{#a}{#=} xrightarrow{#f} xleftarrow{#f} boxed{#x}
cancel{#x} textcolor{#red}{#x} color{#red} phantom{#x} pmod{#n}
`;

// `\left( … \right)`, sized to what's between.
const DELIMITERS = String.raw`( ) [ ] \{ \} | | \langle \rangle \lVert \rVert \lfloor \rfloor \lceil \rceil`;

// Environments: a matrix-like body for the preview, and lines of their own in display math.
const ENVIRONMENTS: Record<string, string> = {
  pmatrix: String.raw`a & b \\ c & d`,
  bmatrix: String.raw`a & b \\ c & d`,
  Bmatrix: String.raw`a & b \\ c & d`,
  vmatrix: String.raw`a & b \\ c & d`,
  Vmatrix: String.raw`a & b \\ c & d`,
  matrix: String.raw`a & b \\ c & d`,
  smallmatrix: String.raw`a & b \\ c & d`,
  cases: String.raw`a & x > 0 \\ b & x \le 0`,
  aligned: String.raw`a &= b \\ &= c`,
  gathered: String.raw`a \\ b`,
};

export interface LatexCommand {
  label: string; // what's typed and matched: `\frac`, `\left(`, `\begin{pmatrix}`
  shown: string; // in the list: `\frac{…}{…}`
  template: Template;
  preview: string; // TeX that shows what it makes
  environment: boolean; // `\begin{…} … \end{…}`: lines of its own in display math
  common: boolean;
}

const words = (list: string) => list.split(/\s+/).filter(Boolean);
const common = new Set(words(COMMON));

const make = (label: string, template: Template, preview: string, environment = false): LatexCommand => ({
  label,
  shown: template.map((part) => part ?? "…").join(""),
  template,
  preview,
  environment,
  common: common.has(label.slice(1)),
});

/** `frac{#}{#}`, `mathbb{#R}`: text and fields (with what the preview shows in them) alternate. */
function withArguments(entry: string): LatexCommand {
  const parts = `\\${entry}`.split(/#([^{}[\]]*)/);
  let letter = 0;
  return make(
    parts[0].split(/[{[]/)[0],
    parts.map((part, i) => (i % 2 ? null : part)),
    parts.map((part, i) => (i % 2 ? part || "abc"[letter++] : part)).join(""),
  );
}

const plain = (name: string) => make(`\\${name}`, [`\\${name}`], `\\${name}`);

const sized = ([open, close]: string[]) =>
  make(`\\left${open}`, [`\\left${open} `, null, ` \\right${close}`], `\\left${open} x \\right${close}`);

const environment = (name: string, body: string) =>
  make(`\\begin{${name}}`, [`\\begin{${name}} `, null, ` \\end{${name}}`], `\\begin{${name}}${body}\\end{${name}}`, true);

const pairs = (list: string[]) => list.flatMap((item, i) => (i % 2 ? [] : [[item, list[i + 1]]]));
const unique = (list: LatexCommand[]) => [...new Map(list.map((command) => [command.shown, command])).values()];

export const LATEX_COMMANDS: LatexCommand[] = unique([
  ...words(WITH_ARGUMENTS).map(withArguments),
  ...pairs(words(DELIMITERS)).map(sized),
  ...Object.entries(ENVIRONMENTS).map(([name, body]) => environment(name, body)),
  ...words([GREEK, SYMBOLS, OPERATORS, RELATIONS, ARROWS, BIG_OPERATORS, DOTS_DELIMITERS_SPACING].join(" ")).map(plain),
]);
