import { ChartLine, Table2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { type ChartData, isTimeAxis, latestOf, MAX_SERIES, type Row, rowsOf, seriesKey, timeFormat, yAxis } from "./chart-data";

/**
 * A connector's chart (`pagefellow.views.Chart`): lines, areas or bars over time or steps, redrawn as
 * a live connector sends more. Series take the palette's colours in order (`--series-1…8` in
 * index.css). Values are never colour-only: the legend shows each series' latest value, the
 * tooltip every series at a point, and the table every value.
 */
export default function ChartView({ view }: { view: ChartData }) {
  const [asTable, setAsTable] = useState(false);
  const rows = useMemo(() => rowsOf(view), [view]);
  const shown = view.series.slice(0, MAX_SERIES);
  const config: ChartConfig = Object.fromEntries(shown.map((s, i) => [seriesKey(i), { label: s.name, color: `var(--series-${i + 1})` }]));
  const formatX = useXFormat(view, rows);
  const formatY = (value: number) => `${formatNumber(value)}${view.unit ? ` ${view.unit}` : ""}`;

  return (
    <figure className="flex flex-col gap-2" aria-label={view.title ?? "Chart"}>
      {/* The title (if any) and the latest values beside the table switch: no empty row without a title. */}
      <figcaption className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1 pt-1">
          {view.title && <span className="text-sm font-medium">{view.title}</span>}
          <Legend view={view} formatY={formatY} />
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setAsTable((on) => !on)}
          aria-label={asTable ? "Show as chart" : "Show as table"}
          className="text-muted-foreground"
        >
          {asTable ? <ChartLine /> : <Table2 />}
        </Button>
      </figcaption>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No data yet</p>
      ) : asTable ? (
        <DataTable view={view} rows={rows} formatX={formatX} />
      ) : (
        <ChartContainer config={config} className="aspect-auto h-48 w-full">
          <Plot view={view} rows={rows} formatX={formatX} formatY={formatY} />
        </ChartContainer>
      )}
      {view.series.length > MAX_SERIES && (
        <p className="text-xs text-muted-foreground">
          {view.series.length - MAX_SERIES} more series are only in the table: a chart keeps to {MAX_SERIES} colours.
        </p>
      )}
    </figure>
  );
}

/** Times as clock times (finer for a short span) or dates; steps as numbers. */
function useXFormat(view: ChartData, rows: Row[]): (x: number) => string {
  const time = isTimeAxis(view);
  const span = rows.length > 1 ? rows[rows.length - 1].x - rows[0].x : 0;
  return useMemo(() => {
    if (!time) return formatNumber;
    const format = new Intl.DateTimeFormat(undefined, timeFormat(span));
    return (x: number) => format.format(x);
  }, [time, span]);
}

interface PlotProps {
  view: ChartData;
  rows: Row[];
  formatX: (x: number) => string;
  formatY: (y: number) => string;
}

// The marks, as the dataviz guide has them: 2px lines, a 10% wash under areas, bars at most 24px with rounded ends.
function Plot({ view, rows, formatX, formatY }: PlotProps) {
  const series = view.series
    .slice(0, MAX_SERIES)
    .map((s, i) => ({ key: seriesKey(i), name: s.name, color: `var(--color-${seriesKey(i)})` }));
  const y = yAxis(view);
  const axes = [
    <CartesianGrid key="grid" vertical={false} />,
    <XAxis
      key="x"
      dataKey="x"
      {...(view.type === "bar"
        ? {}
        : { type: "number" as const, domain: ["dataMin", "dataMax"], scale: isTimeAxis(view) ? "time" : "linear" })}
      tickFormatter={formatX}
      tickLine={false}
      axisLine={false}
      tickMargin={8}
      minTickGap={32}
    />,
    <YAxis
      key="y"
      domain={y?.domain ?? ["auto", "auto"]}
      ticks={y?.ticks}
      tickFormatter={(y: number) => formatNumber(y)}
      tickLine={false}
      axisLine={false}
      width="auto"
    />,
    <ChartTooltip
      key="tooltip"
      cursor={view.type === "bar" ? undefined : { strokeWidth: 1 }}
      content={({ active, payload, label }) => (
        <Readout active={active} payload={payload} label={label} formatX={formatX} formatY={formatY} />
      )}
    />,
  ];
  const common = { data: rows, margin: { top: 4, right: 8, bottom: 0, left: 0 }, accessibilityLayer: true };
  if (view.type === "bar")
    return (
      <BarChart {...common}>
        {axes}
        {series.map((s) => (
          <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
        ))}
      </BarChart>
    );
  if (view.type === "area")
    return (
      <AreaChart {...common}>
        {axes}
        {series.map((s) => (
          <Area
            key={s.key}
            dataKey={s.key}
            name={s.name}
            type="linear"
            stroke={s.color}
            strokeWidth={2}
            fill={s.color}
            fillOpacity={0.1}
            isAnimationActive={false}
          />
        ))}
      </AreaChart>
    );
  return (
    <LineChart {...common}>
      {axes}
      {series.map((s) => (
        <Line
          key={s.key}
          dataKey={s.key}
          name={s.name}
          type="linear"
          stroke={s.color}
          strokeWidth={2}
          dot={false}
          isAnimationActive={false}
        />
      ))}
    </LineChart>
  );
}

/** The tooltip: where the pointer is, then every series' value there — values first, in text colours. */
interface ReadoutProps {
  active?: boolean;
  payload?: ReadonlyArray<{ dataKey?: unknown; name?: unknown; value?: unknown; color?: string }>;
  label?: unknown; // the x where the pointer is
  formatX: (x: number) => string;
  formatY: (y: number) => string;
}

function Readout({ active, payload, label, formatX, formatY }: ReadoutProps) {
  if (!active || !payload?.length) return null;
  return (
    <div className="grid min-w-32 gap-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <div className="text-muted-foreground">{formatX(Number(label))}</div>
      {payload.map((item) => (
        <div key={String(item.dataKey)} className="flex items-center gap-2">
          <span aria-hidden className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: item.color }} />
          <span className="font-medium text-foreground tabular-nums">{typeof item.value === "number" ? formatY(item.value) : "–"}</span>
          <span className="text-muted-foreground">{String(item.name)}</span>
        </div>
      ))}
    </div>
  );
}

/** Each series' name and latest value (one series: just its value, since the title names it). */
function Legend({ view, formatY }: { view: ChartData; formatY: (y: number) => string }) {
  const one = view.series.length === 1;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Latest values">
      {view.series.slice(0, MAX_SERIES).map((series, i) => {
        const latest = latestOf(series);
        return (
          <li key={i} className="flex items-center gap-1.5">
            {!one && (
              <span
                aria-hidden
                className={cn("shrink-0", view.type === "line" ? "h-0.5 w-3 rounded-full" : "size-2.5 rounded-sm")}
                style={{ background: `var(--series-${i + 1})` }}
              />
            )}
            <span className="text-muted-foreground">{series.name}</span>
            <span className="font-medium text-foreground tabular-nums">{latest === null ? "–" : formatY(latest)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Every value, newest first. */
function DataTable({ view, rows, formatX }: { view: ChartData; rows: Row[]; formatX: (x: number) => string }) {
  return (
    <div className="max-h-64 overflow-auto rounded-lg border">
      <Table>
        <TableHeader className="sticky top-0 bg-background">
          <TableRow>
            <TableHead>{view.x_label ?? (isTimeAxis(view) ? "Time" : "x")}</TableHead>
            {view.series.map((s, i) => (
              <TableHead key={i} className="text-right">
                {s.name}
                {view.unit && <span className="font-normal text-muted-foreground"> ({view.unit})</span>}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows
            .map((row, i) => (
              <TableRow key={i}>
                <TableCell className="tabular-nums">{formatX(row.x)}</TableCell>
                {view.series.map((s, j) => (
                  <TableCell key={j} className="text-right tabular-nums">
                    {s.values[i] === null || s.values[i] === undefined ? "–" : formatNumber(s.values[i]!)}
                  </TableCell>
                ))}
              </TableRow>
            ))
            .reverse()}
        </TableBody>
      </Table>
    </div>
  );
}
