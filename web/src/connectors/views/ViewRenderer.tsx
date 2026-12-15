import { lazy, Suspense } from "react";
import type { Schemas, View } from "@/api";
import { RenderedMarkdown } from "@/components/RenderedMarkdown";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CodeBlock } from "@/blocks/CodeBlock";
import { formatNumber } from "@/lib/format";
import { viewImage } from "@/files/image-viewer";
import { cn } from "@/lib/utils";
import { CellView } from "./CellView";
import { PlotlyView } from "./PlotlyView";
import { meterColors, StatusBadge, StatusIcon } from "./status";

function StatsView({ view }: { view: Schemas["Stats"] }) {
  return (
    // Three in a row where the block itself is wide enough: in a column of the page it isn't, however wide the screen.
    <div className="@container">
      <div className="grid grid-cols-2 gap-3 @md:grid-cols-3">
        {view.items.map((stat) => (
          <div key={stat.label} className="flex flex-col gap-1 rounded-lg border bg-background p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">{stat.label}</span>
              {stat.status && stat.status !== "good" && <StatusBadge status={stat.status} />}
              {stat.status === "good" && (
                <span title="OK">
                  <StatusIcon status="good" />
                  <span className="sr-only">OK</span>
                </span>
              )}
            </div>
            <div className="flex items-baseline gap-1">
              <span className="text-2xl font-semibold tracking-tight">
                {typeof stat.value === "number" ? formatNumber(stat.value) : stat.value}
              </span>
              {stat.unit && <span className="text-sm text-muted-foreground">{stat.unit}</span>}
            </div>
            {stat.detail && <span className="text-xs text-muted-foreground">{stat.detail}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

function MeterView({ view }: { view: Schemas["Meter"] }) {
  const percent = view.max > 0 ? Math.min(100, (view.value / view.max) * 100) : 0;
  const unit = view.unit ? ` ${view.unit}` : "";
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="flex items-center gap-1.5 font-medium">
          {view.status && view.status !== "good" && <StatusIcon status={view.status} />}
          {view.label}
        </span>
        <span className="text-muted-foreground tabular-nums">
          <span className="text-foreground">{formatNumber(view.value)}</span> / {formatNumber(view.max)}
          {unit} · {Math.round(percent)}%
        </span>
      </div>
      <Progress value={percent} aria-label={view.label} className={cn("h-2", meterColors(view.status))} />
      {view.detail && <span className="text-xs text-muted-foreground">{view.detail}</span>}
    </div>
  );
}

function TableView({ view }: { view: Schemas["Table"] }) {
  if (view.rows.length === 0) return <p className="text-sm text-muted-foreground">{view.empty}</p>;
  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            {view.columns.map((column) => (
              <TableHead key={column.key} className={cn(column.numeric && "text-right")}>
                {column.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {view.rows.map((row, i) => (
            <TableRow key={i}>
              {view.columns.map((column) => (
                // Text may wrap (shadcn cells don't by default); badges and times keep to one line themselves.
                <TableCell key={column.key} className={cn("whitespace-normal", column.numeric && "text-right tabular-nums")}>
                  <CellView cell={row[column.key] ?? null} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function FactsView({ view }: { view: Schemas["Facts"] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2 text-sm">
      {view.items.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd>
            <CellView cell={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function NoteView({ view }: { view: Schemas["Note"] }) {
  return (
    <p className="flex items-start gap-2 text-sm">
      {view.status && <StatusIcon status={view.status} className="mt-0.5" />}
      <span>{view.text}</span>
    </p>
  );
}

// Charts bring Recharts, Vega-Lite views Vega: each loaded with the first view that needs it, not with the app.
const ChartView = lazy(() => import("./ChartView"));
const VegaView = lazy(() => import("./VegaView"));

function CodeView({ view }: { view: Schemas["Code"] }) {
  const lang = view.language ?? "";
  return <CodeBlock block={{ lang, info: lang, source: view.text }} title={view.title} />;
}

// What an image's `src` may be (Pagefellow checks it too): a picture's own bytes, or one already in Pagefellow.
const IMAGE_SOURCE = /^(\/\.files\/|data:image\/(png|jpeg|gif|webp|svg\+xml);base64,)/;

function ImageView({ view }: { view: Schemas["Image"] }) {
  if (!IMAGE_SOURCE.test(view.src)) return null;
  return (
    <figure className="flex flex-col items-center gap-2">
      <button
        type="button"
        className="max-w-full cursor-zoom-in rounded-md"
        title="View full size"
        onClick={() => viewImage({ src: view.src, alt: view.alt, caption: view.caption ?? null })}
      >
        <img
          src={view.src}
          alt={view.alt}
          className="h-auto max-w-full rounded-md"
          style={view.width ? { width: `${view.width}px` } : undefined}
        />
      </button>
      {view.caption && <figcaption className="text-center text-xs text-muted-foreground">{view.caption}</figcaption>}
    </figure>
  );
}

function SectionView({ view }: { view: Schemas["Section"] }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="not-prose text-sm font-medium">{view.title}</h3>
      <Views views={view.views} />
    </section>
  );
}

/** Draws any connector view; one component per kind. */
export function ViewRenderer({ view }: { view: View }) {
  switch (view.kind) {
    case "stats":
      return <StatsView view={view} />;
    case "meter":
      return <MeterView view={view} />;
    case "table":
      return <TableView view={view} />;
    case "facts":
      return <FactsView view={view} />;
    case "note":
      return <NoteView view={view} />;
    case "chart":
      return (
        <Suspense fallback={<Skeleton className="h-60 w-full" />}>
          <ChartView view={view} />
        </Suspense>
      );
    case "markdown":
      return <RenderedMarkdown text={view.text} />;
    case "code":
      return <CodeView view={view} />;
    case "image":
      return <ImageView view={view} />;
    case "vega":
      return (
        <Suspense fallback={<Skeleton className="h-60 w-full" />}>
          <VegaView view={view} />
        </Suspense>
      );
    case "plotly":
      return <PlotlyView view={view} />;
    case "section":
      return <SectionView view={view} />;
  }
}

export function Views({ views }: { views: View[] }) {
  return (
    <div className="flex flex-col gap-4">
      {views.map((view, i) =>
        // Markdown is page text; sections hold views; everything else draws itself, outside the page's text styles.
        view.kind === "markdown" || view.kind === "section" ? (
          <ViewRenderer key={i} view={view} />
        ) : (
          <div key={i} className="not-prose">
            <ViewRenderer view={view} />
          </div>
        ),
      )}
    </div>
  );
}
