import type { SeriesPoint } from '@/components/charts/format';

/** Counters of one app in one second; absent fields are zero. */
export type LiveSecond = {
    t: number;
    p: number;
    r?: number;
    e4?: number;
    e5?: number;
    d?: number;
    x?: number;
    j?: number;
    jf?: number;
    q?: number;
    o?: number;
    /** Requests per latency bucket, by index into the boundaries. */
    l?: Record<string, number>;
};

export type LiveEvent = {
    id: number;
    at: number;
    p: number;
    type: string;
    label: string | null;
    detail: string | null;
    status: number | string | null;
    tone: 'error' | 'warn' | null;
    duration: number | null;
    source: string | null;
};

export type LiveResponse = {
    from: number;
    to: number;
    seconds: LiveSecond[];
    events: LiveEvent[];
    lag: number;
    servers: unknown[] | null;
};

/** A server on the live page: its newest sample and its last hour of CPU. */
export type LiveServer = {
    id: number;
    name: string;
    cpu_count: number | null;
    last_seen_at: string | null;
    is_online: boolean;
    latest: {
        recorded_at: string;
        cpu: number;
        load: [number, number, number];
        memory: number | null;
        memory_used: number;
        memory_total: number;
        disk: number | null;
        disk_used: number;
        disk_total: number;
    } | null;
    cpu_hour: Array<{ t: number; cpu: number; cpu_max: number }>;
};

/** Points every chart draws, whatever the window. */
export const LIVE_POINTS = 300;

/** Events kept in the browser. */
export const EVENTS_KEPT = 200;

/** Seconds per chart point: one second over five minutes, twelve over an hour. */
export function slotFor(minutes: number): number {
    return Math.max(1, Math.round((minutes * 60) / LIVE_POINTS));
}

/**
 * Lays a response over what the page holds: the seconds it covers are
 * replaced (late counts land), seconds older than the window drop off.
 */
export function mergeSeconds(
    held: LiveSecond[],
    response: Pick<LiveResponse, 'from' | 'to' | 'seconds'>,
    minutes: number,
): LiveSecond[] {
    const oldest = response.to - minutes * 60 + 1;

    return [
        ...held.filter((row) => row.t >= oldest && row.t < response.from),
        ...response.seconds,
    ].sort((a, b) => a.t - b.t || a.p - b.p);
}

/** New events on top, the list capped. */
export function mergeEvents(
    held: LiveEvent[],
    incoming: LiveEvent[],
): LiveEvent[] {
    return [...incoming, ...held].slice(0, EVENTS_KEPT);
}

/**
 * A latency quantile from bucket counts, interpolated inside its bucket as
 * the server does. The open-ended last bucket reads as its lower bound.
 */
export function latencyQuantile(
    buckets: Record<string, number>,
    quantile: number,
    boundaries: number[],
): number | null {
    let samples = 0;

    for (const count of Object.values(buckets)) {
        samples += count;
    }

    if (samples === 0) {
        return null;
    }

    const target = quantile * samples;
    let cumulative = 0;
    let lower = 0;

    for (let index = 0; index <= boundaries.length; index++) {
        const inBucket = buckets[index] ?? 0;
        const upper = boundaries[index];

        if (upper === undefined) {
            return lower;
        }

        if (inBucket > 0 && cumulative + inBucket >= target) {
            return lower + (upper - lower) * ((target - cumulative) / inBucket);
        }

        cumulative += inBucket;
        lower = upper;
    }

    return lower;
}

function addBuckets(
    into: Record<string, number>,
    from?: Record<string, number>,
) {
    if (!from) {
        return;
    }

    for (const [index, count] of Object.entries(from)) {
        into[index] = (into[index] ?? 0) + count;
    }
}

export type LiveTotals = {
    requests: number;
    clientErrors: number;
    serverErrors: number;
    exceptions: number;
    jobs: number;
    failedJobs: number;
    queries: number;
    durationSum: number;
    buckets: Record<string, number>;
    last: number | null;
};

function emptyTotals(): LiveTotals {
    return {
        requests: 0,
        clientErrors: 0,
        serverErrors: 0,
        exceptions: 0,
        jobs: 0,
        failedJobs: 0,
        queries: 0,
        durationSum: 0,
        buckets: {},
        last: null,
    };
}

function addSecond(totals: LiveTotals, row: LiveSecond) {
    totals.requests += row.r ?? 0;
    totals.clientErrors += row.e4 ?? 0;
    totals.serverErrors += row.e5 ?? 0;
    totals.exceptions += row.x ?? 0;
    totals.jobs += row.j ?? 0;
    totals.failedJobs += row.jf ?? 0;
    totals.queries += row.q ?? 0;
    totals.durationSum += row.d ?? 0;
    addBuckets(totals.buckets, row.l);
    totals.last = Math.max(totals.last ?? 0, row.t);
}

/**
 * Totals over the seconds, overall and per app, plus the request rate over
 * the last `rateSeconds` whole seconds before `settled`.
 */
export function summarize(
    seconds: LiveSecond[],
    settled: number,
    rateSeconds = 10,
): {
    all: LiveTotals;
    apps: Map<number, LiveTotals & { rate: number }>;
    rate: number;
} {
    const all = emptyTotals();
    const apps = new Map<number, LiveTotals & { rate: number }>();
    let recent = 0;

    for (const row of seconds) {
        addSecond(all, row);

        let app = apps.get(row.p);

        if (!app) {
            app = { ...emptyTotals(), rate: 0 };
            apps.set(row.p, app);
        }

        addSecond(app, row);

        if (row.t <= settled && row.t > settled - 60) {
            app.rate += (row.r ?? 0) / 60;
        }

        if (row.t <= settled && row.t > settled - rateSeconds) {
            recent += row.r ?? 0;
        }
    }

    return { all, apps, rate: recent / rateSeconds };
}

/**
 * Seconds of requests each latency point reads: a second or two of traffic
 * is too thin for a quantile, and an isolated point draws no line.
 */
export const LATENCY_SPAN_SECONDS = 10;

/**
 * Chart points over the window, `slot` seconds each, ending at `to`:
 * request rate per app (`a<id>`), errors per slot, and p50/p95 latency
 * over the trailing LATENCY_SPAN_SECONDS (or the slot, if wider).
 */
export function buildSeries(
    seconds: LiveSecond[],
    to: number,
    minutes: number,
    boundaries: number[],
): SeriesPoint[] {
    const slot = slotFor(minutes);
    const last = Math.floor(to / slot);
    const first = last - Math.ceil((minutes * 60) / slot) + 1;
    const points = new Map<
        number,
        { point: SeriesPoint; buckets: Record<string, number> }
    >();

    for (let index = first; index <= last; index++) {
        points.set(index, {
            point: {
                t: index * slot,
                requests: 0,
                e5: 0,
                exceptions: 0,
                failed: 0,
            },
            buckets: {},
        });
    }

    for (const row of seconds) {
        const slotted = points.get(Math.floor(row.t / slot));

        if (!slotted) {
            continue;
        }

        const { point } = slotted;
        const key = `a${row.p}`;
        point[key] = Number(point[key] ?? 0) + (row.r ?? 0) / slot;
        point.requests = Number(point.requests) + (row.r ?? 0) / slot;
        point.e5 = Number(point.e5) + (row.e5 ?? 0);
        point.exceptions = Number(point.exceptions) + (row.x ?? 0);
        point.failed = Number(point.failed) + (row.jf ?? 0);
        addBuckets(slotted.buckets, row.l);
    }

    const slots = [...points.values()];
    const span = Math.max(1, Math.ceil(LATENCY_SPAN_SECONDS / slot));

    return slots.map(({ point }, index) => {
        const trailing: Record<string, number> = {};

        for (let back = Math.max(0, index - span + 1); back <= index; back++) {
            addBuckets(trailing, slots[back].buckets);
        }

        return {
            ...point,
            p50: latencyQuantile(trailing, 0.5, boundaries),
            p95: latencyQuantile(trailing, 0.95, boundaries),
        };
    });
}

/** A request rate: one decimal under ten a second, whole above. */
export function formatRate(value: number): string {
    if (value === 0) {
        return '0';
    }

    if (value < 0.1) {
        return '<0.1';
    }

    return value < 10
        ? value.toFixed(1).replace(/\.0$/, '')
        : Math.round(value).toLocaleString('en-GB');
}
