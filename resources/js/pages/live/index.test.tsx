import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inertiaMock, page } from '@/test/inertia-mock';

vi.mock('@inertiajs/react', () => inertiaMock);

const { default: Live } = await import('@/pages/live/index');

const boundaries = [
    1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000, 2500000,
    5000000, 10000000,
];

const NOW = 1_766_059_230;

function answer(body: Record<string, unknown>) {
    return Promise.resolve(
        new Response(
            JSON.stringify({
                from: NOW - 299,
                to: NOW,
                seconds: [],
                events: [],
                lag: 0,
                servers: null,
                ...body,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
}

/** Lets the pending ask answer and React render it. */
async function settle(ms = 0) {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
}

function renderLive() {
    return render(
        <Live
            apps={[
                { id: 1, name: 'Shop', slug: 'shop', server_id: 9 },
                { id: 2, name: 'Blog', slug: 'blog', server_id: 9 },
                { id: 3, name: 'Docs', slug: 'docs', server_id: 10 },
            ]}
            servers={[
                {
                    id: 9,
                    name: 'web-1',
                    cpu_count: 2,
                    last_seen_at: new Date((NOW - 23) * 1000).toISOString(),
                    is_online: true,
                    latest: {
                        recorded_at: new Date((NOW - 23) * 1000).toISOString(),
                        cpu: 41.6,
                        load: [1.6, 0.5, 0.6],
                        memory: 63,
                        memory_used: 1_200_000_000,
                        memory_total: 1_900_000_000,
                        disk: 92,
                        disk_used: 52_000_000_000,
                        disk_total: 57_000_000_000,
                    },
                    cpu_hour: [
                        { t: NOW - 180, cpu: 30, cpu_max: 50 },
                        { t: NOW - 120, cpu: 35, cpu_max: 60 },
                        { t: NOW - 60, cpu: 41.6, cpu_max: 70 },
                    ],
                },
                {
                    id: 10,
                    name: 'db-1',
                    cpu_count: 1,
                    last_seen_at: new Date((NOW - 900) * 1000).toISOString(),
                    is_online: false,
                    latest: null,
                    cpu_hour: [],
                },
            ]}
            windows={[5, 15, 30, 60]}
            latencyBoundaries={boundaries}
        />,
    );
}

describe('live page', () => {
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        window.localStorage.clear();
        page.url = '/archer/live';
        page.props = { currentTeam: { slug: 'archer' } };
        fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('shows each app and the newest events, then asks again a second later for only what changed', async () => {
        fetchMock.mockImplementationOnce(() =>
            answer({
                seconds: [
                    { t: NOW - 20, p: 1, r: 12, e5: 1, l: { 4: 12 } },
                    { t: NOW - 3, p: 2, r: 2 },
                ],
                events: [
                    {
                        id: 8,
                        at: NOW - 3,
                        p: 2,
                        type: 'request',
                        label: 'GET',
                        detail: '/posts/hello',
                        status: 200,
                        tone: null,
                        duration: 30000,
                        source: 'ai',
                    },
                    {
                        id: 7,
                        at: NOW - 20,
                        p: 1,
                        type: 'exception',
                        label: 'RuntimeException',
                        detail: 'Payment failed',
                        status: null,
                        tone: 'error',
                        duration: null,
                        source: null,
                    },
                ],
            }),
        );
        fetchMock.mockImplementation(() =>
            answer({
                from: NOW - 30,
                to: NOW + 1,
                events: [
                    {
                        id: 9,
                        at: NOW + 1,
                        p: 1,
                        type: 'request',
                        label: 'POST',
                        detail: '/checkout',
                        status: 503,
                        tone: 'error',
                        duration: 2000000,
                        source: 'human',
                    },
                ],
            }),
        );

        renderLive();
        await settle();

        expect(screen.getByText('/posts/hello')).toBeTruthy();
        expect(screen.getByRole('status').textContent).toBe('Live');
        expect(screen.getByText('Payment failed')).toBeTruthy();
        expect(screen.getByText('AI')).toBeTruthy();

        const first = new URL(fetchMock.mock.calls[0][0], 'https://x.test');
        expect(first.pathname).toBe('/archer/live/data');
        expect(first.searchParams.get('minutes')).toBe('5');
        expect(first.searchParams.get('since')).toBeNull();

        // Apps busiest first; Docs had nothing in the window.
        const apps = screen.getAllByRole('button', { pressed: false });
        expect(apps.map((button) => button.textContent)).toEqual(
            expect.arrayContaining([expect.stringContaining('Shop')]),
        );
        expect(screen.getByText(/Quiet in this window: Docs/)).toBeTruthy();

        await settle(1000);

        const second = new URL(fetchMock.mock.calls[1][0], 'https://x.test');
        expect(second.searchParams.get('since')).toBe(String(NOW));
        expect(second.searchParams.get('after')).toBe('8');
        expect(screen.getByText('/checkout')).toBeTruthy();

        const events = within(screen.getByRole('list', { name: 'Events' }));
        expect(
            events.getAllByRole('listitem').map((row) => row.dataset.eventType),
        ).toEqual(['request', 'request', 'exception']);
    });

    it('follows one app when its row is clicked, and filters the events', async () => {
        fetchMock.mockImplementation(() =>
            answer({
                seconds: [
                    { t: NOW - 5, p: 1, r: 4 },
                    { t: NOW - 5, p: 2, r: 1 },
                ],
                events: [
                    {
                        id: 2,
                        at: NOW - 5,
                        p: 2,
                        type: 'request',
                        label: 'GET',
                        detail: '/posts',
                        status: 200,
                        tone: null,
                        duration: 1000,
                        source: 'human',
                    },
                    {
                        id: 1,
                        at: NOW - 5,
                        p: 1,
                        type: 'job-attempt',
                        label: 'SendInvoice',
                        detail: null,
                        status: 'failed',
                        tone: 'error',
                        duration: 1000,
                        source: null,
                    },
                ],
            }),
        );

        renderLive();
        await settle();
        expect(screen.getByText('/posts')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: /^Shop/ }));

        expect(screen.queryByText('/posts')).toBeNull();
        expect(screen.getByText('SendInvoice')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Requests' }));
        expect(screen.queryByText('SendInvoice')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'All apps' }));
        fireEvent.click(screen.getByRole('button', { name: 'All' }));
        expect(screen.getByText('/posts')).toBeTruthy();
    });

    it('stops asking while paused and starts a new window from scratch', async () => {
        fetchMock.mockImplementation(() => answer({}));

        renderLive();
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
        await settle(5000);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('status').textContent).toBe('Paused');

        fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
        fireEvent.click(screen.getByRole('button', { name: '15m' }));
        await settle();

        const last = new URL(fetchMock.mock.lastCall![0], 'https://x.test');
        expect(last.searchParams.get('minutes')).toBe('15');
        expect(last.searchParams.get('since')).toBeNull();
        expect(window.localStorage.getItem('laraowl.live.minutes')).toBe('15');
    });

    it("shows each server with its usage and its apps' traffic, and follows one server", async () => {
        fetchMock.mockImplementation(() =>
            answer({
                seconds: [
                    { t: NOW - 30, p: 1, r: 60 },
                    { t: NOW - 30, p: 2, r: 30 },
                    { t: NOW - 30, p: 3, r: 6 },
                ],
                events: [
                    {
                        id: 2,
                        at: NOW - 30,
                        p: 3,
                        type: 'request',
                        label: 'GET',
                        detail: '/guide',
                        status: 200,
                        tone: null,
                        duration: 1000,
                        source: 'human',
                    },
                    {
                        id: 1,
                        at: NOW - 30,
                        p: 1,
                        type: 'request',
                        label: 'GET',
                        detail: '/cart',
                        status: 200,
                        tone: null,
                        duration: 1000,
                        source: 'human',
                    },
                ],
            }),
        );

        const { container } = renderLive();
        await settle();

        const web = within(
            container.querySelector<HTMLElement>('[data-server="web-1"]')!,
        );
        expect(web.getByText('42%')).toBeTruthy();
        expect(web.getByText('2 vCPU')).toBeTruthy();
        expect(web.getByText('92%')).toBeTruthy();
        expect(web.getByText('1.60')).toBeTruthy();
        // Requests a second over the last minute: Shop 1, Blog 0.5, both 1.5.
        expect(web.getByText('Shop')).toBeTruthy();
        expect(web.getByText('1/s')).toBeTruthy();
        expect(web.getByText('0.5/s')).toBeTruthy();
        expect(web.getByText('1.5/s')).toBeTruthy();
        expect(web.getByText('Sampled 23s ago')).toBeTruthy();

        const db = within(
            container.querySelector<HTMLElement>('[data-server="db-1"]')!,
        );
        expect(db.getByText(/Offline · last seen/)).toBeTruthy();
        expect(screen.getByText('1/2 online')).toBeTruthy();

        fireEvent.click(web.getByRole('button', { name: 'Follow' }));

        expect(screen.getByText(/The apps on web-1/)).toBeTruthy();
        expect(web.getByRole('button', { name: 'Following' })).toBeTruthy();
        expect(screen.getByText('/cart')).toBeTruthy();
        expect(screen.queryByText('/guide')).toBeNull();

        fireEvent.click(web.getByRole('button', { name: 'Following' }));
        expect(screen.getByText('/guide')).toBeTruthy();
    });

    it('says so when the server stops answering', async () => {
        fetchMock.mockImplementation(() =>
            Promise.resolve(new Response('', { status: 500 })),
        );
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        renderLive();
        await settle();

        expect(screen.getByRole('status').textContent).toBe('Reconnecting');
        expect(screen.getByText('web-1')).toBeTruthy();
        expect(screen.getByText('42%')).toBeTruthy();
    });
});
