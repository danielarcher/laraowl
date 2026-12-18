import { Head, Link, usePage } from '@inertiajs/react';
import { format } from 'date-fns';
import { Pause, Play, Radio } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
    ChartCard,
    LegendItem,
    StatCell,
} from '@/components/charts/chart-card';
import {
    categoryColors,
    formatCount,
    formatDuration,
    seriesColor,
} from '@/components/charts/format';
import { TimeSeriesChart } from '@/components/charts/time-series-chart';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useLiveFeed } from '@/hooks/use-live-feed';
import { usePersistedState } from '@/hooks/use-persisted-state';
import type { LiveEvent, LiveTotals } from '@/lib/live';
import {
    buildSeries,
    formatRate,
    LATENCY_SPAN_SECONDS,
    latencyQuantile,
    slotFor,
    summarize,
} from '@/lib/live';
import { cn } from '@/lib/utils';

type App = { id: number; name: string; slug: string };

type ServerSample = {
    id: number;
    name: string;
    cpu_count: number | null;
    is_online: boolean;
    latest: {
        recorded_at: string;
        cpu: number;
        memory: number | null;
        load: [number, number, number];
    } | null;
};

type Props = {
    apps: App[];
    servers: ServerSample[];
    windows: number[];
    latencyBoundaries: number[];
};

type EventFilter = 'all' | 'requests' | 'errors' | 'work';

const EVENT_FILTERS: Array<{ key: EventFilter; label: string }> = [
    { key: 'all', label: 'All' },
    { key: 'requests', label: 'Requests' },
    { key: 'errors', label: 'Errors' },
    { key: 'work', label: 'Jobs & tasks' },
];

const TYPE_LABELS: Record<string, string> = {
    exception: 'Exception',
    'job-attempt': 'Job',
    command: 'Command',
    'scheduled-task': 'Task',
    mail: 'Mail',
    notification: 'Notification',
};

const SOURCE_LABELS: Record<string, string> = {
    search: 'search',
    ai: 'AI',
    monitor: 'monitor',
    bot: 'bot',
};

function windowLabel(minutes: number): string {
    return minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`;
}

/** "5 minutes", "hour": what follows "last" in a sentence. */
function windowPhrase(minutes: number): string {
    if (minutes === 60) {
        return 'hour';
    }

    return minutes > 60 ? `${minutes / 60} hours` : `${minutes} minutes`;
}

function matchesFilter(event: LiveEvent, filter: EventFilter): boolean {
    switch (filter) {
        case 'requests':
            return event.type === 'request';
        case 'errors':
            return event.tone !== null || event.type === 'exception';
        case 'work':
            return ['job-attempt', 'command', 'scheduled-task'].includes(
                event.type,
            );
        default:
            return true;
    }
}

/**
 * Apps ranked by requests in the window get the palette in order, so the
 * busiest keep the same colour in the chart, the table and the events.
 */
function rankColors(
    apps: App[],
    totals: Map<number, LiveTotals>,
): Map<number, string> {
    const busy = (id: number) => totals.get(id)?.requests ?? 0;
    const ranked = [...apps].sort(
        (a, b) => busy(b.id) - busy(a.id) || a.name.localeCompare(b.name),
    );

    return new Map(
        ranked.map((app, index) => [
            app.id,
            categoryColors[index] ?? seriesColor.muted,
        ]),
    );
}

function StatusPill({
    paused,
    failing,
    lag,
    started,
}: {
    paused: boolean;
    failing: boolean;
    lag: number;
    started: boolean;
}) {
    const label = paused
        ? 'Paused'
        : failing
          ? 'Reconnecting'
          : !started
            ? 'Connecting'
            : lag >= 1
              ? `Live · ${lag.toFixed(1)}s behind`
              : 'Live';

    return (
        <div
            role="status"
            className="flex h-8 items-center gap-2 rounded-md border border-border px-2.5 text-[11px] font-medium text-muted-foreground"
        >
            <span
                aria-hidden
                className={cn(
                    'size-1.5 rounded-full',
                    paused
                        ? 'bg-muted-foreground/50'
                        : failing
                          ? 'bg-series-warn'
                          : 'live-beat bg-series-good',
                )}
            />
            <span className="tabular-nums">{label}</span>
        </div>
    );
}

function WindowTabs({
    windows,
    minutes,
    onChange,
}: {
    windows: number[];
    minutes: number;
    onChange: (minutes: number) => void;
}) {
    return (
        <div
            role="group"
            aria-label="Window"
            className="flex h-8 items-center rounded-md border border-border bg-muted/50 p-0.5"
        >
            {windows.map((option) => (
                <button
                    key={option}
                    type="button"
                    aria-pressed={option === minutes}
                    onClick={() => onChange(option)}
                    className={cn(
                        'flex h-full w-10 items-center justify-center rounded-sm text-[11px] font-medium tracking-tight transition-colors',
                        option === minutes
                            ? 'bg-background text-foreground shadow-sm ring-1 ring-border'
                            : 'text-muted-foreground hover:text-foreground',
                    )}
                >
                    {windowLabel(option)}
                </button>
            ))}
        </div>
    );
}

function EventRow({
    event,
    app,
    color,
}: {
    event: LiveEvent;
    app: App | undefined;
    color: string;
}) {
    const isRequest = event.type === 'request';

    return (
        <li
            data-event-type={event.type}
            className="live-row grid grid-cols-[4.5rem_minmax(0,8rem)_5.5rem_minmax(0,1fr)_3.5rem_4.5rem] items-center gap-3 border-b border-border/50 px-4 py-1.5 text-xs last:border-b-0"
        >
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {format(new Date(event.at * 1000), 'HH:mm:ss')}
            </span>
            <span className="flex min-w-0 items-center gap-1.5">
                <span
                    aria-hidden
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ background: color }}
                />
                <span className="truncate text-foreground/80">
                    {app?.name ?? 'Unknown app'}
                </span>
            </span>
            <span
                className={cn(
                    'w-fit rounded-sm border border-border px-1.5 py-px font-mono text-[10px] font-medium tracking-tight',
                    event.tone === 'error' || event.type === 'exception'
                        ? 'border-series-error/40 text-series-error'
                        : 'text-muted-foreground',
                )}
            >
                {isRequest
                    ? (event.label ?? 'GET')
                    : (TYPE_LABELS[event.type] ?? event.type)}
            </span>
            <span className="flex min-w-0 items-baseline gap-2">
                <span className="truncate font-mono text-[11px] text-foreground">
                    {isRequest ? event.detail : event.label}
                </span>
                {!isRequest && event.detail && (
                    <span className="truncate text-[11px] text-muted-foreground">
                        {event.detail}
                    </span>
                )}
                {event.source && SOURCE_LABELS[event.source] && (
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                        {SOURCE_LABELS[event.source]}
                    </span>
                )}
            </span>
            <span
                className={cn(
                    'text-right font-mono text-[11px] tabular-nums',
                    event.tone === 'error'
                        ? 'text-series-error'
                        : event.tone === 'warn'
                          ? 'text-series-warn'
                          : 'text-muted-foreground',
                )}
            >
                {event.status ?? ''}
            </span>
            <span className="text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                {event.duration === null ? '' : formatDuration(event.duration)}
            </span>
        </li>
    );
}

export default function Live({
    apps,
    servers: initialServers,
    windows,
    latencyBoundaries,
}: Props) {
    const { props }: any = usePage();
    const teamSlug: string = props.currentTeam?.slug ?? '';
    const [stored, setStored] = usePersistedState(
        'laraowl.live.minutes',
        windows.map(String),
        String(windows[0]),
    );
    const minutes = Number(stored);
    const [paused, setPaused] = useState(false);
    const [focus, setFocus] = useState<number | null>(null);
    const [eventFilter, setEventFilter] = useState<EventFilter>('all');
    const feed = useLiveFeed<ServerSample>(
        teamSlug,
        minutes,
        paused,
        initialServers,
    );

    const appsById = useMemo(
        () => new Map(apps.map((app) => [app.id, app])),
        [apps],
    );
    const to = feed.to;
    // The newest seconds are still filling while the drain catches up.
    const settled = to === null ? 0 : to - Math.ceil(feed.lag) - 1;
    const shown = useMemo(
        () =>
            focus === null
                ? feed.seconds
                : feed.seconds.filter((row) => row.p === focus),
        [feed.seconds, focus],
    );
    const everything = useMemo(
        () => summarize(feed.seconds, settled),
        [feed.seconds, settled],
    );
    const summary = useMemo(() => summarize(shown, settled), [shown, settled]);
    const colors = useMemo(
        () => rankColors(apps, everything.apps),
        [apps, everything.apps],
    );
    const series = useMemo(
        () =>
            to === null
                ? []
                : buildSeries(shown, to, minutes, latencyBoundaries),
        [shown, to, minutes, latencyBoundaries],
    );
    const slot = slotFor(minutes);
    const ranked = [...apps].sort(
        (a, b) =>
            (everything.apps.get(b.id)?.requests ?? 0) -
                (everything.apps.get(a.id)?.requests ?? 0) ||
            a.name.localeCompare(b.name),
    );
    const active = ranked.filter((app) => everything.apps.has(app.id));
    const quiet = ranked.filter((app) => !everything.apps.has(app.id));
    const chartApps = active.filter(
        (app) =>
            (focus === null || app.id === focus) &&
            (everything.apps.get(app.id)?.requests ?? 0) > 0,
    );
    const events = feed.events
        .filter((event) => focus === null || event.p === focus)
        .filter((event) => matchesFilter(event, eventFilter))
        .slice(0, 100);
    const p95 = latencyQuantile(summary.all.buckets, 0.95, latencyBoundaries);
    const started = feed.updatedAt !== null;

    return (
        <>
            <Head title="Live" />

            <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                        Live
                    </h1>
                    <p className="mt-1 text-[13px] text-foreground/45">
                        {focus === null
                            ? `Every app, second by second`
                            : (appsById.get(focus)?.name ?? 'One app')}{' '}
                        · last {windowPhrase(minutes)} ·{' '}
                        {slot === 1
                            ? 'one point a second'
                            : `${slot}-second points`}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <StatusPill
                        paused={paused}
                        failing={feed.failing}
                        lag={feed.lag}
                        started={started}
                    />
                    <WindowTabs
                        windows={windows}
                        minutes={minutes}
                        onChange={(next) => setStored(String(next))}
                    />
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1.5 px-2.5 text-[11px] font-medium"
                        onClick={() => setPaused((current) => !current)}
                    >
                        {paused ? (
                            <Play className="size-3.5" />
                        ) : (
                            <Pause className="size-3.5" />
                        )}
                        {paused ? 'Resume' : 'Pause'}
                    </Button>
                </div>
            </div>

            {apps.length === 0 ? (
                <Card className="items-center gap-3 border-border bg-card p-10 text-center">
                    <Radio className="size-10 text-foreground/20" />
                    <div className="text-lg font-semibold text-foreground">
                        No apps yet
                    </div>
                    <Link
                        href={`/${teamSlug}/projects/create`}
                        className="text-[13px] text-foreground/60 underline-offset-4 hover:text-foreground hover:underline"
                    >
                        Add your first application
                    </Link>
                </Card>
            ) : (
                <>
                    <Card className="live-static grid grid-cols-2 gap-0 divide-border/60 overflow-hidden border-border bg-card p-0 sm:grid-cols-3 sm:divide-x xl:grid-cols-6">
                        <StatCell
                            label="Requests / s"
                            value={formatRate(summary.rate)}
                            hint="last 10 seconds"
                        />
                        <StatCell
                            label="Requests"
                            value={formatCount(summary.all.requests)}
                            hint={`in the last ${windowPhrase(minutes)}`}
                        />
                        <StatCell
                            label="p95 response"
                            value={p95 === null ? '—' : formatDuration(p95)}
                            hint="95% of requests finish within"
                        />
                        <StatCell
                            label="Server errors"
                            value={formatCount(summary.all.serverErrors)}
                            tone={
                                summary.all.serverErrors > 0
                                    ? 'error'
                                    : undefined
                            }
                            hint={`${formatCount(summary.all.clientErrors)} client errors`}
                        />
                        <StatCell
                            label="Exceptions"
                            value={formatCount(summary.all.exceptions)}
                            tone={
                                summary.all.exceptions > 0 ? 'error' : undefined
                            }
                        />
                        <StatCell
                            label="Jobs"
                            value={formatCount(summary.all.jobs)}
                            tone={
                                summary.all.failedJobs > 0 ? 'warn' : undefined
                            }
                            hint={`${formatCount(summary.all.failedJobs)} failed`}
                        />
                    </Card>

                    <ChartCard
                        className="live-static"
                        title="Requests per second"
                        value={formatRate(summary.rate)}
                        legend={
                            focus !== null && (
                                <button
                                    type="button"
                                    onClick={() => setFocus(null)}
                                    className="text-[11px] text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
                                >
                                    All apps
                                </button>
                            )
                        }
                    >
                        <TimeSeriesChart
                            data={series}
                            height={220}
                            syncId="live"
                            format={formatRate}
                            decimals
                            series={chartApps.map((app) => ({
                                key: `a${app.id}`,
                                name: app.name,
                                color: colors.get(app.id) ?? seriesColor.ok,
                                kind: 'bar',
                                stack: 'apps',
                            }))}
                            footer={(point) => ({
                                name: 'All shown',
                                value: formatRate(Number(point.requests ?? 0)),
                            })}
                        />
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 pt-2 pb-1">
                            {chartApps.map((app) => (
                                <LegendItem
                                    key={app.id}
                                    color={colors.get(app.id) ?? seriesColor.ok}
                                    label={app.name}
                                    value={formatCount(
                                        everything.apps.get(app.id)?.requests ??
                                            0,
                                    )}
                                />
                            ))}
                            {chartApps.length === 0 && (
                                <span className="text-[11px] text-muted-foreground">
                                    {started
                                        ? 'No requests in this window yet.'
                                        : 'Connecting…'}
                                </span>
                            )}
                        </div>
                    </ChartCard>

                    <div className="grid gap-4 lg:grid-cols-2">
                        <ChartCard
                            title="Response time"
                            legend={
                                <span className="text-[11px] text-muted-foreground">
                                    over the trailing{' '}
                                    {Math.max(slot, LATENCY_SPAN_SECONDS)}{' '}
                                    seconds
                                </span>
                            }
                        >
                            <TimeSeriesChart
                                data={series}
                                height={160}
                                syncId="live"
                                format={formatDuration}
                                series={[
                                    {
                                        key: 'p50',
                                        name: 'p50',
                                        color: seriesColor.avg,
                                        kind: 'line',
                                    },
                                    {
                                        key: 'p95',
                                        name: 'p95',
                                        color: seriesColor.p95,
                                        kind: 'line',
                                        dashed: true,
                                    },
                                ]}
                            />
                        </ChartCard>
                        <ChartCard title="Errors">
                            <TimeSeriesChart
                                data={series}
                                height={160}
                                syncId="live"
                                series={[
                                    {
                                        key: 'e5',
                                        name: 'Server errors',
                                        color: seriesColor.error,
                                        kind: 'bar',
                                        stack: 'errors',
                                    },
                                    {
                                        key: 'exceptions',
                                        name: 'Exceptions',
                                        color: seriesColor.warn,
                                        kind: 'bar',
                                        stack: 'errors',
                                    },
                                    {
                                        key: 'failed',
                                        name: 'Failed jobs',
                                        color: seriesColor.muted,
                                        kind: 'bar',
                                        stack: 'errors',
                                    },
                                ]}
                            />
                        </ChartCard>
                    </div>

                    <div className="grid gap-4 xl:grid-cols-3">
                        <section className="rounded-lg border border-border bg-card xl:col-span-2">
                            <header className="flex items-center justify-between px-4 pt-3.5 pb-2">
                                <h3 className="text-xs font-medium text-muted-foreground">
                                    Apps
                                </h3>
                                <span className="text-[11px] text-muted-foreground">
                                    Click an app to follow only it
                                </span>
                            </header>
                            <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem_4rem_4.5rem_4.5rem_4.5rem] gap-3 border-y border-border/60 px-4 py-1.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                                <span>App</span>
                                <span
                                    className="text-right"
                                    title="Requests per second over the last minute"
                                >
                                    Req/s 1m
                                </span>
                                <span className="text-right">Requests</span>
                                <span className="text-right">5xx</span>
                                <span className="text-right">Exceptions</span>
                                <span className="text-right">p95</span>
                                <span className="text-right">Last seen</span>
                            </div>
                            <ul>
                                {active.map((app) => {
                                    const totals = everything.apps.get(app.id)!;
                                    const appP95 = latencyQuantile(
                                        totals.buckets,
                                        0.95,
                                        latencyBoundaries,
                                    );

                                    return (
                                        <li key={app.id}>
                                            <button
                                                type="button"
                                                aria-pressed={focus === app.id}
                                                onClick={() =>
                                                    setFocus((current) =>
                                                        current === app.id
                                                            ? null
                                                            : app.id,
                                                    )
                                                }
                                                className={cn(
                                                    'grid w-full grid-cols-[minmax(0,1fr)_4.5rem_4.5rem_4rem_4.5rem_4.5rem_4.5rem] items-center gap-3 border-b border-border/50 px-4 py-2 text-left text-xs transition-colors hover:bg-muted/50',
                                                    focus === app.id &&
                                                        'bg-muted/70',
                                                    focus !== null &&
                                                        focus !== app.id &&
                                                        'opacity-50',
                                                )}
                                            >
                                                <span className="flex min-w-0 items-center gap-2">
                                                    <span
                                                        aria-hidden
                                                        className="size-2 shrink-0 rounded-full"
                                                        style={{
                                                            background:
                                                                colors.get(
                                                                    app.id,
                                                                ),
                                                        }}
                                                    />
                                                    <span className="truncate font-medium text-foreground">
                                                        {app.name}
                                                    </span>
                                                </span>
                                                <span className="text-right font-mono tabular-nums">
                                                    {formatRate(totals.rate)}
                                                </span>
                                                <span className="text-right font-mono text-muted-foreground tabular-nums">
                                                    {formatCount(
                                                        totals.requests,
                                                    )}
                                                </span>
                                                <span
                                                    className={cn(
                                                        'text-right font-mono tabular-nums',
                                                        totals.serverErrors > 0
                                                            ? 'text-series-error'
                                                            : 'text-muted-foreground',
                                                    )}
                                                >
                                                    {formatCount(
                                                        totals.serverErrors,
                                                    )}
                                                </span>
                                                <span
                                                    className={cn(
                                                        'text-right font-mono tabular-nums',
                                                        totals.exceptions > 0
                                                            ? 'text-series-error'
                                                            : 'text-muted-foreground',
                                                    )}
                                                >
                                                    {formatCount(
                                                        totals.exceptions,
                                                    )}
                                                </span>
                                                <span className="text-right font-mono text-muted-foreground tabular-nums">
                                                    {appP95 === null
                                                        ? '—'
                                                        : formatDuration(
                                                              appP95,
                                                          )}
                                                </span>
                                                <span className="text-right font-mono text-muted-foreground tabular-nums">
                                                    {totals.last === null ||
                                                    to === null
                                                        ? '—'
                                                        : `${Math.max(0, to - totals.last)}s ago`}
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                            {quiet.length > 0 && (
                                <p className="px-4 py-2.5 text-[11px] text-muted-foreground">
                                    Quiet in this window:{' '}
                                    {quiet.map((app) => app.name).join(', ')}
                                </p>
                            )}
                        </section>

                        <section className="rounded-lg border border-border bg-card">
                            <header className="flex items-center justify-between px-4 pt-3.5 pb-2">
                                <h3 className="text-xs font-medium text-muted-foreground">
                                    Servers
                                </h3>
                                <span className="text-[11px] text-muted-foreground">
                                    agents report every minute
                                </span>
                            </header>
                            <ul className="border-t border-border/60">
                                {feed.servers.map((server) => (
                                    <li
                                        key={server.id}
                                        className="grid grid-cols-[minmax(0,1fr)_3.5rem_3.5rem_3rem] items-center gap-3 border-b border-border/50 px-4 py-2 text-xs last:border-b-0"
                                    >
                                        <span className="flex min-w-0 items-center gap-2">
                                            <span
                                                aria-hidden
                                                className={cn(
                                                    'size-1.5 shrink-0 rounded-full',
                                                    server.is_online
                                                        ? 'bg-series-good'
                                                        : 'bg-series-error',
                                                )}
                                            />
                                            <Link
                                                href={`/${teamSlug}/servers/${server.id}?period=1h`}
                                                className="truncate font-medium text-foreground hover:underline"
                                            >
                                                {server.name}
                                            </Link>
                                        </span>
                                        <span
                                            className="text-right font-mono tabular-nums"
                                            title="CPU"
                                        >
                                            {server.latest
                                                ? `${Math.round(server.latest.cpu)}%`
                                                : '—'}
                                        </span>
                                        <span
                                            className="text-right font-mono text-muted-foreground tabular-nums"
                                            title="Memory"
                                        >
                                            {server.latest?.memory === null ||
                                            server.latest === null
                                                ? '—'
                                                : `${Math.round(server.latest.memory)}%`}
                                        </span>
                                        <span
                                            className="text-right font-mono text-muted-foreground tabular-nums"
                                            title="Load, 1 minute"
                                        >
                                            {server.latest
                                                ? server.latest.load[0].toFixed(
                                                      2,
                                                  )
                                                : '—'}
                                        </span>
                                    </li>
                                ))}
                                {feed.servers.length === 0 && (
                                    <li className="px-4 py-3 text-[11px] text-muted-foreground">
                                        No servers report yet.
                                    </li>
                                )}
                            </ul>
                        </section>
                    </div>

                    <section className="rounded-lg border border-border bg-card">
                        <header className="flex flex-wrap items-center justify-between gap-3 px-4 pt-3.5 pb-2">
                            <h3 className="text-xs font-medium text-muted-foreground">
                                Events
                                <span className="ml-2 font-mono text-foreground/70 tabular-nums">
                                    {events.length}
                                </span>
                            </h3>
                            <div
                                role="group"
                                aria-label="Event filter"
                                className="flex rounded-md border border-border p-0.5 text-[11px]"
                            >
                                {EVENT_FILTERS.map((option) => (
                                    <button
                                        key={option.key}
                                        type="button"
                                        aria-pressed={
                                            eventFilter === option.key
                                        }
                                        onClick={() =>
                                            setEventFilter(option.key)
                                        }
                                        className={cn(
                                            'rounded-sm px-2 py-0.5 transition-colors',
                                            eventFilter === option.key
                                                ? 'bg-muted text-foreground'
                                                : 'text-muted-foreground hover:text-foreground',
                                        )}
                                    >
                                        {option.label}
                                    </button>
                                ))}
                            </div>
                        </header>
                        <ol
                            aria-label="Events"
                            className="max-h-[32rem] overflow-y-auto border-t border-border/60"
                        >
                            {events.map((event) => (
                                <EventRow
                                    key={event.id}
                                    event={event}
                                    app={appsById.get(event.p)}
                                    color={
                                        colors.get(event.p) ?? seriesColor.muted
                                    }
                                />
                            ))}
                            {events.length === 0 && (
                                <li className="px-4 py-6 text-center text-[11px] text-muted-foreground">
                                    {started
                                        ? 'Nothing yet. New events appear here as they arrive.'
                                        : 'Connecting…'}
                                </li>
                            )}
                        </ol>
                    </section>
                </>
            )}
        </>
    );
}
