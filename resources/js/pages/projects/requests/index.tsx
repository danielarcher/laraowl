import { Head, Link, usePage, router } from '@inertiajs/react';
import {
    Activity,
    AlertCircle,
    ArrowUpRight,
    ChevronDown,
    ChevronUp,
    ChevronsUpDown,
    Globe,
    History,
    X,
} from 'lucide-react';
import type { MouseEvent } from 'react';
import { useState } from 'react';
import { ActivityCharts } from '@/components/charts/activity-charts';
import { seriesColor } from '@/components/charts/format';
import { EmptyState } from '@/components/empty-state';
import { Pagination } from '@/components/pagination';
import { RouteFilter, routeFilterUrl } from '@/components/route-filter';
import { SourceFilter } from '@/components/source-filter';
import type { SourcePoint, TrafficSourceKey } from '@/components/source-filter';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { UserFilter } from '@/components/user-filter';
import type { RequestUser } from '@/components/user-filter';
import { useLiveReload } from '@/hooks/use-live-reload';
import AppLayout from '@/layouts/app-layout';
import { monitoringQuery } from '@/lib/monitoring-query';
import { cn, formatMicroSeconds, formatCompactNumber } from '@/lib/utils';
import { show as showRecord } from '@/routes/records';
import { show as showRequest } from '@/routes/requests';
import { show as showUser } from '@/routes/users';

type UserActivity = {
    id: number;
    at: string;
    hash: string;
    method: string;
    path: string;
    url: string | null;
    status: number | null;
    duration: number | null;
};

const activityTime = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
});

/** The URL's path and query, or the route when the client sent no URL. */
function activityTarget(entry: UserActivity): string {
    if (!entry.url) {
        return entry.path || '(no route)';
    }

    try {
        const url = new URL(entry.url);

        return `${url.pathname}${url.search}`;
    } catch {
        return entry.url;
    }
}

export default function RequestsIndex({
    requests,
    timeSeries,
    stats,
    overview,
    sources,
    source_totals,
    source_series,
    routes,
    filter = null,
    users = [],
    user = null,
    activity = [],
    period,
    from,
    to,
    sort: currentSort = 'total',
    direction: currentDirection = 'desc',
}: {
    requests: any;
    timeSeries: any;
    stats: any;
    overview: any;
    /** The traffic sources the figures and routes count. */
    sources?: string[];
    /** Requests per source over the period, counted or not. */
    source_totals?: Partial<Record<TrafficSourceKey, number>>;
    /** Requests per source over the period, one point per chart slot. */
    source_series?: SourcePoint[];
    /** The routes (group hashes) the charts are narrowed to; none = all. */
    routes?: string[];
    /** The text the route list is filtered by, if any. */
    filter?: string | null;
    /** The period's most active signed-in users. */
    users?: RequestUser[];
    /** The user the page is narrowed to, if any. */
    user?: RequestUser | null;
    /** The user's latest requests, newest first. */
    activity?: UserActivity[];
    period?: string | null;
    from?: string | null;
    to?: string | null;
    sort?: string;
    direction?: string;
}) {
    const { props }: any = usePage();
    const teamSlug = props.current_team?.slug || props.currentTeam?.slug;
    const currentProject = props.current_project || props.currentProject;
    const projectSlug =
        props.current_project?.slug || props.currentProject?.slug;

    useLiveReload(currentProject?.id);

    const data = requests.data || [];

    // Moves at once, before the page answers.
    const [chosenRoutes, setChosenRoutes] = useState<string[] | null>(null);
    const selectedRoutes = chosenRoutes ?? routes ?? [];

    const visitRoutes = (next: string[]) => {
        setChosenRoutes(next);
        const params = new URLSearchParams(window.location.search);

        if (next.length) {
            params.set('routes', next.join(','));
        } else {
            params.delete('routes');
        }

        const query = params.toString();
        router.get(
            `${window.location.pathname}${query ? `?${query}` : ''}`,
            {},
            {
                preserveState: true,
                preserveScroll: true,
                replace: true,
                onFinish: () => setChosenRoutes(null),
            },
        );
    };

    /**
     * Click charts just this route (again: all routes); Cmd, Ctrl or
     * Shift-click adds it to or takes it from the routes charted.
     */
    const toggleRoute = (hash: string, event: MouseEvent) => {
        const picked = selectedRoutes.includes(hash);

        if (event.metaKey || event.ctrlKey || event.shiftKey) {
            visitRoutes(
                picked
                    ? selectedRoutes.filter((route) => route !== hash)
                    : [...selectedRoutes, hash],
            );

            return;
        }

        visitRoutes(
            picked && selectedRoutes.length === 1 ? [] : [String(hash)],
        );
    };

    const routeLabel = (hash: string) => {
        const row = data.find((req: any) => req.hash === hash);

        return row
            ? `${row.method} ${row.path || '(no route)'}`
            : hash.slice(0, 8);
    };
    const requestDetailsHref = (hash: string | number) =>
        showRequest.url(
            {
                current_team: teamSlug,
                project: projectSlug,
                hash,
            },
            monitoringQuery({ period, from, to }),
        );

    const handleSort = (column: string) => {
        const newDirection =
            currentSort === column && currentDirection === 'desc'
                ? 'asc'
                : 'desc';
        router.get(
            window.location.pathname,
            {
                ...Object.fromEntries(
                    new URLSearchParams(window.location.search),
                ),
                sort: column,
                direction: newDirection,
            },
            { preserveScroll: true, preserveState: true },
        );
    };

    const renderSortIcon = (column: string) => {
        if (currentSort !== column) {
            return (
                <ChevronsUpDown className="ml-1 inline h-3 w-3 opacity-40" />
            );
        }

        return currentDirection === 'asc' ? (
            <ChevronUp className="ml-1 inline h-3 w-3" />
        ) : (
            <ChevronDown className="ml-1 inline h-3 w-3" />
        );
    };

    const getMethodColor = (method: string) => {
        switch (method?.toUpperCase()) {
            case 'POST':
                return 'text-emerald-400 font-bold';
            case 'GET':
                return 'text-blue-400 font-bold';
            case 'DELETE':
                return 'text-red-400 font-bold';
            case 'PUT':
                return 'text-yellow-400 font-bold';
            default:
                return 'text-muted-foreground';
        }
    };

    return (
        <>
            <Head title="Requests Monitoring" />

            <div className="space-y-8">
                <div className="space-y-2">
                    <SourceFilter
                        selected={sources ?? []}
                        totals={source_totals ?? {}}
                        series={source_series ?? []}
                    />
                    <UserFilter
                        users={users}
                        selected={user}
                        profileHref={
                            user
                                ? showUser.url(
                                      {
                                          current_team: teamSlug,
                                          project: projectSlug,
                                          hash: user.hash,
                                      },
                                      monitoringQuery({ period, from, to }),
                                  )
                                : undefined
                        }
                    />
                </div>

                <div className="space-y-3">
                    {selectedRoutes.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className="mr-1 text-muted-foreground">
                                Charting
                            </span>
                            {selectedRoutes.map((hash) => (
                                <button
                                    key={hash}
                                    type="button"
                                    onClick={() =>
                                        visitRoutes(
                                            selectedRoutes.filter(
                                                (route) => route !== hash,
                                            ),
                                        )
                                    }
                                    title="Stop charting this route"
                                    className="flex h-6 items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2 font-mono text-foreground transition-colors hover:bg-muted"
                                >
                                    {routeLabel(hash)}
                                    <X className="size-3 text-muted-foreground" />
                                </button>
                            ))}
                            <button
                                type="button"
                                onClick={() => visitRoutes([])}
                                className="ml-1 text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
                            >
                                All routes
                            </button>
                            {['1h', '3h', '6h'].includes(period ?? '') && (
                                <span className="ml-auto text-muted-foreground">
                                    10-minute points
                                </span>
                            )}
                        </div>
                    )}

                    <ActivityCharts
                        data={timeSeries}
                        title="Requests"
                        total={overview?.total ?? stats.requests}
                        series={[
                            {
                                key: 'ok',
                                name: '1/2/3xx',
                                color: seriesColor.ok,
                                total: overview?.ok,
                            },
                            {
                                key: 'client_error',
                                name: '4xx',
                                color: seriesColor.warn,
                                total: overview?.client_error,
                            },
                            {
                                key: 'server_error',
                                name: '5xx',
                                color: seriesColor.error,
                                total: overview?.server_error,
                            },
                        ]}
                        latency={overview?.latency}
                        histogram={overview?.histogram}
                    />
                </div>

                {/* Table Section */}
                <div className="space-y-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex items-center gap-2 font-bold text-foreground">
                            <Globe className="h-4 w-4 text-muted-foreground" />
                            <span>
                                {formatCompactNumber(
                                    requests.total ?? data.length,
                                )}{' '}
                                {(requests.total ?? data.length) === 1
                                    ? 'Route'
                                    : 'Routes'}
                            </span>
                            {filter && (
                                <span className="text-xs font-normal text-muted-foreground">
                                    matching the filter
                                </span>
                            )}
                        </div>
                        <RouteFilter value={filter} />
                    </div>

                    <div className="overflow-hidden rounded-lg border border-border bg-card">
                        {data.length > 0 ? (
                            <>
                                <Table>
                                    <TableHeader className="bg-muted/30">
                                        <TableRow className="border-border hover:bg-transparent">
                                            <TableHead
                                                className="cursor-pointer text-[10px] font-bold text-muted-foreground uppercase select-none hover:text-foreground"
                                                onClick={() =>
                                                    handleSort('method')
                                                }
                                            >
                                                Method
                                                {renderSortIcon('method')}
                                            </TableHead>
                                            <TableHead
                                                className="cursor-pointer text-[10px] font-bold text-muted-foreground uppercase select-none hover:text-foreground"
                                                onClick={() =>
                                                    handleSort('path')
                                                }
                                            >
                                                Path
                                                {renderSortIcon('path')}
                                            </TableHead>
                                            <TableHead
                                                className="cursor-pointer text-center text-[10px] font-bold text-muted-foreground uppercase select-none hover:text-foreground"
                                                onClick={() =>
                                                    handleSort('ok_count')
                                                }
                                            >
                                                1/2/3xx
                                                {renderSortIcon('ok_count')}
                                            </TableHead>
                                            <TableHead
                                                className="cursor-pointer text-center text-[10px] font-bold text-muted-foreground uppercase select-none hover:text-foreground"
                                                onClick={() =>
                                                    handleSort(
                                                        'client_error_count',
                                                    )
                                                }
                                            >
                                                4xx
                                                {renderSortIcon(
                                                    'client_error_count',
                                                )}
                                            </TableHead>
                                            <TableHead
                                                className="cursor-pointer text-center text-[10px] font-bold text-muted-foreground uppercase select-none hover:text-foreground"
                                                onClick={() =>
                                                    handleSort(
                                                        'server_error_count',
                                                    )
                                                }
                                            >
                                                5xx
                                                {renderSortIcon(
                                                    'server_error_count',
                                                )}
                                            </TableHead>
                                            <TableHead
                                                className="cursor-pointer text-right text-[10px] font-bold text-muted-foreground uppercase select-none hover:text-foreground"
                                                onClick={() =>
                                                    handleSort('total')
                                                }
                                            >
                                                Total
                                                {renderSortIcon('total')}
                                            </TableHead>
                                            <TableHead
                                                className="cursor-pointer text-right text-[10px] font-bold text-muted-foreground uppercase select-none hover:text-foreground"
                                                onClick={() =>
                                                    handleSort('avg_duration')
                                                }
                                            >
                                                Avg
                                                {renderSortIcon('avg_duration')}
                                            </TableHead>
                                            <TableHead
                                                className="cursor-pointer text-right text-[10px] font-bold text-muted-foreground uppercase select-none hover:text-foreground"
                                                onClick={() =>
                                                    handleSort('p95_duration')
                                                }
                                            >
                                                P95
                                                {renderSortIcon('p95_duration')}
                                            </TableHead>
                                            <TableHead className="w-[50px]"></TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {data.map((req: any, index: number) => {
                                            const picked =
                                                selectedRoutes.includes(
                                                    req.hash,
                                                );

                                            return (
                                                <TableRow
                                                    key={index}
                                                    onClick={(event) =>
                                                        toggleRoute(
                                                            req.hash,
                                                            event,
                                                        )
                                                    }
                                                    aria-selected={picked}
                                                    title={
                                                        picked
                                                            ? 'Charted · click to chart all routes, Cmd/Shift-click to remove'
                                                            : 'Click to chart this route · Cmd/Shift-click to add it'
                                                    }
                                                    className={cn(
                                                        'group cursor-pointer border-border transition-[background-color,opacity] duration-150 select-none hover:bg-muted/30',
                                                        picked &&
                                                            'bg-muted/50 shadow-[inset_2px_0_0_var(--series-avg)] hover:bg-muted/60',
                                                        selectedRoutes.length >
                                                            0 &&
                                                            !picked &&
                                                            'opacity-55 hover:opacity-100',
                                                    )}
                                                >
                                                    <TableCell
                                                        className={`text-[10px] font-bold uppercase ${getMethodColor(req.method)}`}
                                                    >
                                                        {req.method}
                                                    </TableCell>
                                                    <TableCell>
                                                        <div className="flex items-center gap-2">
                                                            <Globe className="h-3 w-3 text-muted-foreground/50" />
                                                            <span className="font-mono text-xs text-foreground/90">
                                                                {req.path}
                                                            </span>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell className="text-center font-mono text-xs text-foreground/60">
                                                        {formatCompactNumber(
                                                            req.ok_count || 0,
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-center font-mono text-xs text-foreground/60">
                                                        {formatCompactNumber(
                                                            req.client_error_count ||
                                                                0,
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-center font-mono text-xs font-bold text-red-500">
                                                        {req.server_error_count >
                                                        0 ? (
                                                            <span className="flex items-center justify-center gap-1">
                                                                <AlertCircle className="h-3 w-3" />{' '}
                                                                {formatCompactNumber(
                                                                    req.server_error_count,
                                                                )}
                                                            </span>
                                                        ) : (
                                                            '0'
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-right font-mono text-xs font-bold text-foreground">
                                                        {formatCompactNumber(
                                                            req.total || 0,
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-right font-mono text-xs text-foreground/90">
                                                        {formatMicroSeconds(
                                                            req.avg_duration,
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-right font-mono text-xs font-bold text-foreground/90">
                                                        {formatMicroSeconds(
                                                            req.p95_duration,
                                                        )}
                                                    </TableCell>
                                                    <TableCell>
                                                        <Link
                                                            href={requestDetailsHref(
                                                                req.hash,
                                                            )}
                                                            onClick={(event) =>
                                                                event.stopPropagation()
                                                            }
                                                            title="Open route"
                                                        >
                                                            <div className="rounded border border-border bg-muted p-1 transition-all group-hover:border-border">
                                                                <ArrowUpRight className="h-3 w-3" />
                                                            </div>
                                                        </Link>
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        })}
                                    </TableBody>
                                </Table>
                                <Pagination
                                    links={requests.links}
                                    meta={requests}
                                />
                            </>
                        ) : filter ? (
                            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-6 py-10 text-sm text-muted-foreground">
                                <span>
                                    No routes match{' '}
                                    <span className="font-mono text-foreground">
                                        {filter}
                                    </span>
                                </span>
                                <Link
                                    href={routeFilterUrl('')}
                                    preserveState={false}
                                    preserveScroll
                                    replace
                                    className="text-xs underline-offset-2 transition-colors hover:text-foreground hover:underline"
                                >
                                    Clear the filter
                                </Link>
                            </div>
                        ) : (
                            <div className="p-12">
                                <EmptyState
                                    title="No Requests Tracked"
                                    description="We haven't captured any requests for this project yet. Make sure your application is sending data to Laraowl."
                                    icon={Activity}
                                />
                            </div>
                        )}
                    </div>
                </div>

                {user && (
                    <div className="space-y-4">
                        <div className="flex items-center gap-2 font-bold text-foreground">
                            <History className="h-4 w-4 text-muted-foreground" />
                            <span>Activity</span>
                            <span className="text-xs font-normal text-muted-foreground">
                                {user.name || user.key}'s latest requests
                                {selectedRoutes.length > 0 &&
                                    ' on the charted routes'}
                            </span>
                        </div>
                        <div className="overflow-hidden rounded-lg border border-border bg-card">
                            {activity.length > 0 ? (
                                <Table>
                                    <TableHeader className="bg-muted/30">
                                        <TableRow className="border-border hover:bg-transparent">
                                            <TableHead className="text-[10px] font-bold text-muted-foreground uppercase">
                                                Time
                                            </TableHead>
                                            <TableHead className="text-[10px] font-bold text-muted-foreground uppercase">
                                                Method
                                            </TableHead>
                                            <TableHead className="text-[10px] font-bold text-muted-foreground uppercase">
                                                URL
                                            </TableHead>
                                            <TableHead className="text-center text-[10px] font-bold text-muted-foreground uppercase">
                                                Status
                                            </TableHead>
                                            <TableHead className="text-right text-[10px] font-bold text-muted-foreground uppercase">
                                                Duration
                                            </TableHead>
                                            <TableHead className="w-[50px]"></TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {activity.map((entry) => (
                                            <TableRow
                                                key={entry.id}
                                                className="group border-border hover:bg-muted/30"
                                            >
                                                <TableCell className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                                                    {activityTime.format(
                                                        new Date(entry.at),
                                                    )}
                                                </TableCell>
                                                <TableCell
                                                    className={`text-[10px] font-bold uppercase ${getMethodColor(entry.method)}`}
                                                >
                                                    {entry.method}
                                                </TableCell>
                                                <TableCell
                                                    className="max-w-[480px] truncate font-mono text-xs text-foreground/90"
                                                    title={
                                                        entry.url ?? entry.path
                                                    }
                                                >
                                                    {activityTarget(entry)}
                                                </TableCell>
                                                <TableCell
                                                    className={cn(
                                                        'text-center font-mono text-xs',
                                                        (entry.status ?? 0) >=
                                                            500
                                                            ? 'font-bold text-red-500'
                                                            : (entry.status ??
                                                                    0) >= 400
                                                              ? 'text-yellow-500'
                                                              : 'text-foreground/60',
                                                    )}
                                                >
                                                    {entry.status ?? '—'}
                                                </TableCell>
                                                <TableCell className="text-right font-mono text-xs text-foreground/90">
                                                    {entry.duration === null
                                                        ? '—'
                                                        : formatMicroSeconds(
                                                              entry.duration,
                                                          )}
                                                </TableCell>
                                                <TableCell>
                                                    <Link
                                                        href={showRecord.url({
                                                            current_team:
                                                                teamSlug,
                                                            project:
                                                                projectSlug,
                                                            record: entry.id,
                                                        })}
                                                        title="Open request"
                                                    >
                                                        <div className="rounded border border-border bg-muted p-1">
                                                            <ArrowUpRight className="h-3 w-3" />
                                                        </div>
                                                    </Link>
                                                </TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            ) : (
                                <p className="p-6 text-center text-xs text-muted-foreground">
                                    No requests from this user in the period.
                                </p>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </>
    );
}

RequestsIndex.layout = (page: any) => (
    <AppLayout
        children={page}
        breadcrumbs={[{ title: 'Requests', href: '#' }]}
    />
);
