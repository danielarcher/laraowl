import { Link } from '@inertiajs/react';
import { useId } from 'react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, YAxis } from 'recharts';
import { ChartTooltipCard } from '@/components/charts/chart-tooltip';
import type { LiveServer } from '@/lib/live';
import { formatRate } from '@/lib/live';
import { formatAgo, formatBytes, usageTone } from '@/lib/server-metrics';
import { cn } from '@/lib/utils';

type HostedApp = { id: number; name: string; server_id: number | null };

/** A sample older than two agent runs is worth a second look. */
const STALE_SECONDS = 150;

/**
 * Quiet until it matters: neutral while usage is fine, the shared amber and
 * red thresholds once it is not.
 */
function meterTone(percent: number | null): { bar: string; text: string } {
    if (percent !== null && percent >= 70) {
        const tone = usageTone(percent);

        return { bar: tone.bar, text: tone.text };
    }

    return { bar: 'bg-foreground/30', text: 'text-foreground/80' };
}

function Meter({
    label,
    percent,
    value,
    title,
}: {
    label: string;
    percent: number | null;
    value: string;
    title: string;
}) {
    const tone = meterTone(percent);

    return (
        <div className="min-w-0" title={title}>
            <div className="flex items-baseline justify-between gap-2 text-[10px]">
                <span className="font-medium tracking-wide text-muted-foreground uppercase">
                    {label}
                </span>
                <span className={cn('font-mono tabular-nums', tone.text)}>
                    {value}
                </span>
            </div>
            <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-muted">
                <div
                    className={cn(
                        'h-full rounded-full transition-[width] duration-700 ease-out',
                        tone.bar,
                    )}
                    style={{
                        width: `${Math.min(100, Math.max(0, percent ?? 0))}%`,
                    }}
                />
            </div>
        </div>
    );
}

/** CPU over the last hour, a point a minute, on a fixed 0–100% scale. */
function CpuHour({ server, color }: { server: LiveServer; color: string }) {
    const gradient = useId().replace(/:/g, '');

    if (server.cpu_hour.length < 2) {
        return (
            <div className="flex h-8 items-center text-[10px] text-muted-foreground/70">
                The CPU line fills in over the first hour.
            </div>
        );
    }

    const average =
        server.cpu_hour.reduce((sum, point) => sum + point.cpu, 0) /
        server.cpu_hour.length;
    const peak = Math.max(...server.cpu_hour.map((point) => point.cpu_max));

    return (
        <div>
            <div className="h-8" aria-label={`${server.name} CPU, last hour`}>
                <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                        data={server.cpu_hour}
                        margin={{ top: 2, right: 0, bottom: 0, left: 0 }}
                    >
                        <defs>
                            <linearGradient
                                id={gradient}
                                x1="0"
                                y1="0"
                                x2="0"
                                y2="1"
                            >
                                <stop
                                    offset="0%"
                                    stopColor={color}
                                    stopOpacity={0.22}
                                />
                                <stop
                                    offset="100%"
                                    stopColor={color}
                                    stopOpacity={0}
                                />
                            </linearGradient>
                        </defs>
                        <YAxis hide domain={[0, 100]} />
                        <Tooltip
                            isAnimationActive={false}
                            cursor={{
                                stroke: 'var(--chart-axis)',
                                strokeOpacity: 0.4,
                                strokeDasharray: '3 3',
                            }}
                            content={({ active, payload }) => {
                                if (!active || !payload?.length) {
                                    return null;
                                }

                                const point = payload[0].payload as {
                                    t: number;
                                    cpu: number;
                                    cpu_max: number;
                                };

                                return (
                                    <ChartTooltipCard
                                        t={point.t}
                                        slot={60}
                                        rows={[
                                            {
                                                name: 'CPU',
                                                color,
                                                value: `${Math.round(point.cpu)}%`,
                                            },
                                            {
                                                name: 'Peak',
                                                color,
                                                dashed: true,
                                                value: `${Math.round(point.cpu_max)}%`,
                                            },
                                        ]}
                                    />
                                );
                            }}
                        />
                        <Area
                            dataKey="cpu"
                            type="monotone"
                            stroke={color}
                            strokeWidth={1.25}
                            fill={`url(#${gradient})`}
                            dot={false}
                            activeDot={{ r: 2.5, strokeWidth: 0 }}
                            isAnimationActive={false}
                        />
                    </AreaChart>
                </ResponsiveContainer>
            </div>
            <div className="mt-0.5 flex justify-between text-[10px] text-muted-foreground/70 tabular-nums">
                <span>1h ago</span>
                <span>
                    avg {Math.round(average)}% · peak {Math.round(peak)}%
                </span>
            </div>
        </div>
    );
}

function ServerRow({
    server,
    hosted,
    rates,
    colors,
    now,
    followed,
    onFollow,
    teamSlug,
}: {
    server: LiveServer;
    hosted: HostedApp[];
    rates: Map<number, number>;
    colors: Map<number, string>;
    now: number | null;
    followed: boolean;
    onFollow: () => void;
    teamSlug: string;
}) {
    const latest = server.latest;
    const cpuTone = usageTone(latest?.cpu);
    const hot = latest !== null && latest.cpu >= 70;
    const lineColor = hot ? cpuTone.hex : 'var(--muted-foreground)';
    const age =
        latest && now !== null
            ? Math.max(
                  0,
                  Math.round(now - Date.parse(latest.recorded_at) / 1000),
              )
            : null;
    const loadPerCpu =
        latest && server.cpu_count ? latest.load[0] / server.cpu_count : null;
    const traffic = hosted.reduce(
        (sum, app) => sum + (rates.get(app.id) ?? 0),
        0,
    );

    return (
        <li
            data-server={server.name}
            className={cn(
                'border-b border-border/50 px-4 py-3 transition-colors last:border-b-0',
                followed && 'bg-muted/50',
            )}
        >
            <div className="flex items-center gap-2">
                <span
                    aria-hidden
                    className={cn(
                        'size-1.5 shrink-0 rounded-full',
                        !server.last_seen_at
                            ? 'bg-muted-foreground/40'
                            : server.is_online
                              ? 'bg-series-good'
                              : 'bg-series-error',
                    )}
                />
                <Link
                    href={`/${teamSlug}/servers/${server.id}?period=1h`}
                    className="truncate text-[13px] font-medium text-foreground underline-offset-2 hover:underline"
                >
                    {server.name}
                </Link>
                {server.cpu_count && (
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                        {server.cpu_count} vCPU
                    </span>
                )}
                {hosted.length > 0 && (
                    <button
                        type="button"
                        aria-pressed={followed}
                        onClick={onFollow}
                        className={cn(
                            'ml-1 shrink-0 rounded-sm border px-1.5 py-px text-[10px] font-medium transition-colors',
                            followed
                                ? 'border-foreground/25 text-foreground'
                                : 'border-border text-muted-foreground hover:text-foreground',
                        )}
                        title={`Show only the apps on ${server.name}`}
                    >
                        {followed ? 'Following' : 'Follow'}
                    </button>
                )}
                <span className="ml-auto flex items-baseline gap-1.5">
                    <span
                        className={cn(
                            'text-base font-semibold tracking-tight tabular-nums',
                            hot ? cpuTone.text : 'text-foreground',
                        )}
                    >
                        {latest ? `${Math.round(latest.cpu)}%` : '—'}
                    </span>
                    <span className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                        CPU
                    </span>
                </span>
            </div>

            {latest ? (
                <div
                    className={cn(
                        'mt-2 space-y-2.5',
                        !server.is_online && 'opacity-50',
                    )}
                >
                    <CpuHour server={server} color={lineColor} />
                    <div className="grid grid-cols-3 gap-4">
                        <Meter
                            label="Mem"
                            percent={latest.memory}
                            value={
                                latest.memory === null
                                    ? '—'
                                    : `${Math.round(latest.memory)}%`
                            }
                            title={`Memory ${formatBytes(latest.memory_used)} of ${formatBytes(latest.memory_total)}`}
                        />
                        <Meter
                            label="Disk"
                            percent={latest.disk}
                            value={
                                latest.disk === null
                                    ? '—'
                                    : `${Math.round(latest.disk)}%`
                            }
                            title={`Disk ${formatBytes(latest.disk_used)} of ${formatBytes(latest.disk_total)}`}
                        />
                        <Meter
                            label="Load"
                            percent={
                                loadPerCpu === null ? null : loadPerCpu * 100
                            }
                            value={latest.load[0].toFixed(2)}
                            title={`Load ${latest.load.map((value) => value.toFixed(2)).join(' · ')} (1, 5, 15 min)${server.cpu_count ? ` on ${server.cpu_count} vCPU` : ''}`}
                        />
                    </div>
                </div>
            ) : (
                <div className="mt-2 text-[11px] text-muted-foreground">
                    Waiting for the first sample.
                </div>
            )}

            <div className="mt-2.5 flex items-baseline gap-3 text-[11px]">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
                    {hosted.map((app) => (
                        <span
                            key={app.id}
                            className="flex min-w-0 items-center gap-1.5"
                        >
                            <span
                                aria-hidden
                                className="size-1.5 shrink-0 rounded-full"
                                style={{
                                    background:
                                        colors.get(app.id) ??
                                        'var(--series-muted)',
                                }}
                            />
                            <span className="truncate text-foreground/70">
                                {app.name}
                            </span>
                            <span className="font-mono text-muted-foreground tabular-nums">
                                {formatRate(rates.get(app.id) ?? 0)}/s
                            </span>
                        </span>
                    ))}
                    {hosted.length > 1 && (
                        <span
                            className="flex items-center gap-1.5"
                            title="Requests per second over the last minute, all its apps"
                        >
                            <span className="text-muted-foreground">all</span>
                            <span className="font-mono text-foreground/80 tabular-nums">
                                {formatRate(traffic)}/s
                            </span>
                        </span>
                    )}
                    {hosted.length === 0 && (
                        <span className="text-muted-foreground">
                            No apps linked
                        </span>
                    )}
                </div>
                <span
                    className={cn(
                        'shrink-0 text-[10px] tabular-nums',
                        !server.is_online && server.last_seen_at
                            ? 'text-series-error'
                            : age !== null && age > STALE_SECONDS
                              ? 'text-series-warn'
                              : 'text-muted-foreground/70',
                    )}
                    title={
                        latest
                            ? `Newest sample ${latest.recorded_at}`
                            : undefined
                    }
                >
                    {!server.last_seen_at
                        ? 'Never reported'
                        : !server.is_online
                          ? `Offline · last seen ${formatAgo(server.last_seen_at)}`
                          : age === null
                            ? ''
                            : `Sampled ${age < 60 ? `${age}s` : `${Math.floor(age / 60)}m ${age % 60}s`} ago`}
                </span>
            </div>
        </li>
    );
}

/**
 * The team's servers on the live page: CPU over the last hour, memory,
 * disk and load against the vCPUs, and the live traffic of the apps each
 * one runs. Following a server narrows the whole page to its apps.
 */
export function LiveServers({
    servers,
    apps,
    rates,
    colors,
    now,
    followed,
    onFollow,
    teamSlug,
}: {
    servers: LiveServer[];
    apps: HostedApp[];
    rates: Map<number, number>;
    colors: Map<number, string>;
    now: number | null;
    followed: number | null;
    onFollow: (serverId: number | null) => void;
    teamSlug: string;
}) {
    const online = servers.filter((server) => server.is_online).length;

    return (
        <section className="flex flex-col rounded-lg border border-border bg-card">
            <header className="flex items-center justify-between px-4 pt-3.5 pb-2">
                <h3 className="text-xs font-medium text-muted-foreground">
                    Servers
                    {servers.length > 0 && (
                        <span
                            className={cn(
                                'ml-2 tabular-nums',
                                online < servers.length
                                    ? 'text-series-error'
                                    : 'text-foreground/70',
                            )}
                        >
                            {online}/{servers.length} online
                        </span>
                    )}
                </h3>
                <span className="text-[11px] text-muted-foreground">
                    agents sample every minute
                </span>
            </header>
            <ul className="border-t border-border/60">
                {servers.map((server) => (
                    <ServerRow
                        key={server.id}
                        server={server}
                        hosted={apps.filter(
                            (app) => app.server_id === server.id,
                        )}
                        rates={rates}
                        colors={colors}
                        now={now}
                        followed={followed === server.id}
                        onFollow={() =>
                            onFollow(followed === server.id ? null : server.id)
                        }
                        teamSlug={teamSlug}
                    />
                ))}
                {servers.length === 0 && (
                    <li className="px-4 py-3 text-[11px] text-muted-foreground">
                        No servers report yet.
                    </li>
                )}
            </ul>
        </section>
    );
}
