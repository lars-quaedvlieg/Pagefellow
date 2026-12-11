import { Table2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { loader as vegaLoader } from "vega";
import embed, { type VisualizationSpec } from "vega-embed";
import { expressionInterpreter } from "vega-interpreter";
import type { Config } from "vega-lite";
import type { Schemas } from "@/api";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { chartTokens, type ChartTokens } from "@/lib/chart-tokens";
import { useDarkMode } from "@/theme";
import { CellView } from "./CellView";
import { StatusIcon } from "./status";
import { vegaTitle } from "./vega-title";

/**
 * A Vega-Lite spec from a connector (any chart Vega-Lite draws), in Pagefellow's look: its series
 * colours in their fixed order, fonts and quiet axes from the theme's tokens, 2 px lines, rounded
 * bar ends, a tooltip on every mark. Redrawn when the theme or the spec changes.
 *
 * Safe by construction: expressions are interpreted, never compiled to code (vega-interpreter),
 * and nothing is fetched (data comes in the spec), so a spec can only draw.
 */

const loader = vegaLoader();
loader.sanitize = () => Promise.reject(new Error("Data isn't fetched from URLs: put it in the spec (`data.values`)"));

/** Pagefellow's look, from its tokens (they differ between the themes). */
function hubConfig(t: ChartTokens): Config {
  const quiet = { labelColor: t.muted, titleColor: t.muted, labelFont: t.font, titleFont: t.font, labelFontSize: 11, titleFontSize: 11 };
  return {
    background: "transparent",
    font: t.font,
    view: { stroke: null, continuousHeight: 240 },
    range: { category: t.series },
    axis: { ...quiet, domainColor: t.rule, gridColor: t.rule, tickColor: t.rule, titleFontWeight: 500 },
    axisX: { labelAngle: 0 }, // labels read across; overlapping ones are thinned out (Vega's labelOverlap)
    legend: { ...quiet, titleFontWeight: 500 },
    header: quiet,
    title: { color: t.ink, font: t.font, fontSize: 13, fontWeight: 500, anchor: "start", subtitleColor: t.muted },
    mark: { tooltip: true, color: t.series[0] }, // one colour: the first series
    line: { strokeWidth: 2 },
    bar: { cornerRadiusEnd: 4 },
    point: { size: 64, filled: true },
  };
}

/** A single view fills the block's width unless the spec says otherwise (facets and concatenations size themselves). */
function sized(spec: Record<string, unknown>): VisualizationSpec {
  const single = "mark" in spec || "layer" in spec;
  return (single && !("width" in spec) ? { width: "container", ...spec } : spec) as VisualizationSpec;
}

/** The spec's own rows, when it has them inline: for the table view. */
function rowsOf(spec: Record<string, unknown>): Record<string, unknown>[] | null {
  const values = (spec.data as { values?: unknown } | undefined)?.values;
  return Array.isArray(values) && values.length && values.every((row) => row && typeof row === "object" && !Array.isArray(row))
    ? (values as Record<string, unknown>[])
    : null;
}

const TABLE_ROWS = 200;

export default function VegaView({ view }: { view: Schemas["Vega"] }) {
  const host = useRef<HTMLDivElement>(null);
  const dark = useDarkMode();
  const [problem, setProblem] = useState<string | null>(null);
  const [asTable, setAsTable] = useState(false);
  const rows = useMemo(() => rowsOf(view.spec), [view.spec]);
  const label = vegaTitle(view.spec);

  useEffect(() => {
    if (asTable || !host.current) return;
    let finalize = () => {};
    let gone = false;
    embed(host.current, sized(view.spec), {
      renderer: "svg",
      actions: false,
      config: hubConfig(chartTokens(host.current)),
      ast: true,
      expr: expressionInterpreter,
      loader,
      tooltip: { theme: dark ? "dark" : "light" },
    })
      .then((result) => {
        if (gone) result.finalize();
        else {
          finalize = () => result.finalize();
          setProblem(null);
        }
      })
      .catch((error: Error) => !gone && setProblem(error.message));
    return () => {
      gone = true;
      finalize();
    };
  }, [view.spec, dark, asTable]);

  return (
    <figure aria-label={label} className="flex flex-col gap-2">
      {rows && (
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={asTable ? "Show as chart" : "Show as table"}
            aria-pressed={asTable}
            onClick={() => setAsTable(!asTable)}
          >
            <Table2 />
          </Button>
        </div>
      )}
      {problem && (
        <p className="flex items-start gap-2 text-sm">
          <StatusIcon status="critical" className="mt-0.5" />
          <span>This Vega-Lite spec doesn't draw: {problem}</span>
        </p>
      )}
      {asTable && rows ? (
        <div className="max-h-80 overflow-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                {Object.keys(rows[0]).map((key) => (
                  <TableHead key={key}>{key}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(0, TABLE_ROWS).map((row, i) => (
                <TableRow key={i}>
                  {Object.keys(rows[0]).map((key) => (
                    <TableCell key={key}>
                      <CellView cell={typeof row[key] === "object" ? JSON.stringify(row[key]) : (row[key] as string | number | null)} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div ref={host} className="w-full [&_svg]:max-w-full" />
      )}
    </figure>
  );
}
