import { describe, expect, it } from 'vitest';
import {
    buildSeries,
    formatRate,
    latencyQuantile,
    mergeEvents,
    mergeSeconds,
    slotFor,
    summarize,
} from '@/lib/live';
import type { LiveEvent } from '@/lib/live';

const boundaries = [
    1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000, 2500000,
    5000000, 10000000,
];

describe('live window', () => {
    it('keeps about 300 points whatever the window', () => {
        expect([5, 15, 30, 60].map(slotFor)).toEqual([1, 3, 6, 12]);
    });

    it('replaces the seconds an answer covers, so late counts land, and drops what left the window', () => {
        const held = [
            { t: 1000, p: 1, r: 1 },
            { t: 1270, p: 1, r: 2 },
            { t: 1290, p: 1, r: 1 },
            { t: 1290, p: 2, r: 4 },
        ];

        const merged = mergeSeconds(
            held,
            { from: 1280, to: 1302, seconds: [{ t: 1290, p: 1, r: 3 }] },
            5,
        );

        // 1000 is older than 5 minutes before 1302; the app 2 row at 1290 was
        // not in the answer, so that second had nothing for it after all.
        expect(merged).toEqual([
            { t: 1270, p: 1, r: 2 },
            { t: 1290, p: 1, r: 3 },
        ]);
    });

    it('puts new events on top and keeps the list short', () => {
        const event = (id: number) => ({ id }) as LiveEvent;
        const held = Array.from({ length: 200 }, (_, index) =>
            event(200 - index),
        );

        const merged = mergeEvents(held, [event(202), event(201)]);

        expect(merged).toHaveLength(200);
        expect(merged.slice(0, 3).map((e) => e.id)).toEqual([202, 201, 200]);
    });

    it('reads latency quantiles inside their bucket, like the server', () => {
        // 10 requests ≤ 1 ms, 10 between 25 and 50 ms.
        const buckets = { 0: 10, 4: 10 };

        expect(latencyQuantile(buckets, 0.5, boundaries)).toBe(1000);
        expect(latencyQuantile(buckets, 0.95, boundaries)).toBe(47500);
        expect(latencyQuantile({}, 0.95, boundaries)).toBeNull();
        expect(latencyQuantile({ 12: 1 }, 0.95, boundaries)).toBe(10000000);
    });

    it('slots seconds into chart points with a request rate per app', () => {
        const points = buildSeries(
            [
                { t: 1197, p: 1, r: 6, l: { 4: 6 } },
                { t: 1198, p: 2, r: 3, e5: 1 },
                { t: 1199, p: 1, r: 3, x: 2 },
            ],
            1199,
            15,
            boundaries,
        );

        expect(points).toHaveLength(300);
        expect(points.at(-1)).toMatchObject({
            t: 1197,
            a1: 3,
            a2: 1,
            requests: 4,
            e5: 1,
            exceptions: 2,
            p95: 48750,
        });
        expect(points[0]).toMatchObject({ requests: 0, p95: null });
    });

    it('reads latency over the trailing ten seconds, so sparse traffic still draws a line', () => {
        const points = buildSeries(
            [{ t: 1190, p: 1, r: 1, l: { 4: 1 } }],
            1200,
            5,
            boundaries,
        );

        const p95At = (t: number) => points.find((point) => point.t === t)?.p95;

        expect(p95At(1189)).toBeNull();
        expect(p95At(1190)).toBe(48750);
        expect(p95At(1199)).toBe(48750);
        expect(p95At(1200)).toBeNull();
    });

    it('rates only seconds that have settled', () => {
        const seconds = [
            { t: 100, p: 1, r: 20 },
            { t: 109, p: 1, r: 10 },
            // Still filling: after the settled second.
            { t: 111, p: 1, r: 500 },
        ];

        const { rate, all, apps } = summarize(seconds, 110);

        expect(rate).toBe(1);
        expect(all.requests).toBe(530);
        expect(all.last).toBe(111);
        expect(apps.get(1)?.rate).toBe(0.5);
    });

    it('formats rates for an axis and a figure', () => {
        expect(
            [0, 0.04, 0.25, 3, 12.6, 1500].map((value) => formatRate(value)),
        ).toEqual(['0', '<0.1', '0.3', '3', '13', '1,500']);
    });
});
