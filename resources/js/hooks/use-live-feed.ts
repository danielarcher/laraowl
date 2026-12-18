import { useEffect, useRef, useState } from 'react';
import LiveController from '@/actions/App/Http/Controllers/Teams/LiveController';
import type { LiveEvent, LiveResponse, LiveSecond } from '@/lib/live';
import { mergeEvents, mergeSeconds } from '@/lib/live';

/** One ask a second: the server's counts are a second fine. */
const INTERVAL_MS = 1000;

/** After a failed ask, wait this long before the next. */
const RETRY_MS = 3000;

/** Servers report once a minute; ask for their samples every so often. */
const SERVERS_EVERY = 15;

export type LiveFeed<Server> = {
    seconds: LiveSecond[];
    events: LiveEvent[];
    /** The server's clock at the last answer, in unix seconds. */
    to: number | null;
    /** Seconds the oldest waiting batch has been waiting. */
    lag: number;
    servers: Server[];
    /** When the last answer came, in browser milliseconds. */
    updatedAt: number | null;
    failing: boolean;
};

type Held<Server> = LiveFeed<Server> & { window: string };

/**
 * Keeps the live window of a team current: the whole window on the first
 * ask, then each second only what changed. Asks stop while paused or while
 * the tab is hidden, and pick up where they left off. Another window starts
 * from scratch.
 */
export function useLiveFeed<Server>(
    team: string,
    minutes: number,
    paused: boolean,
    initialServers: Server[],
): LiveFeed<Server> {
    const window = `${team}:${minutes}`;
    const [held, setHeld] = useState<Held<Server>>(() => ({
        window,
        seconds: [],
        events: [],
        to: null,
        lag: 0,
        servers: initialServers,
        updatedAt: null,
        failing: false,
    }));
    const cursor = useRef<{
        window: string;
        since: number | null;
        after: number | null;
    }>({ window, since: null, after: null });
    const [visible, setVisible] = useState(
        () =>
            typeof document === 'undefined' ||
            document.visibilityState !== 'hidden',
    );

    useEffect(() => {
        const onChange = () =>
            setVisible(document.visibilityState !== 'hidden');
        document.addEventListener('visibilitychange', onChange);

        return () => document.removeEventListener('visibilitychange', onChange);
    }, []);

    useEffect(() => {
        if (paused || !visible) {
            return;
        }

        if (cursor.current.window !== window) {
            cursor.current = { window, since: null, after: null };
        }

        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let asks = 0;
        let controller: AbortController | undefined;

        const ask = async () => {
            const started = Date.now();
            controller = new AbortController();
            const { since, after } = cursor.current;
            let next = INTERVAL_MS;

            try {
                const response = await fetch(
                    LiveController.data.url(
                        { current_team: team },
                        {
                            query: {
                                minutes,
                                since: since ?? undefined,
                                after: after ?? undefined,
                                servers:
                                    asks % SERVERS_EVERY === 0 ? 1 : undefined,
                            },
                        },
                    ),
                    {
                        headers: { Accept: 'application/json' },
                        credentials: 'same-origin',
                        signal: controller.signal,
                    },
                );

                if (!response.ok) {
                    throw new Error(`Live data answered ${response.status}`);
                }

                const data = (await response.json()) as LiveResponse;

                if (stopped) {
                    return;
                }

                asks++;
                cursor.current = {
                    window,
                    since: data.to,
                    after: data.events[0]?.id ?? after,
                };
                setHeld((current) => {
                    const same = current.window === window;

                    return {
                        window,
                        seconds: mergeSeconds(
                            same ? current.seconds : [],
                            data,
                            minutes,
                        ),
                        events: mergeEvents(
                            same ? current.events : [],
                            data.events,
                        ),
                        to: data.to,
                        lag: data.lag,
                        servers:
                            (data.servers as Server[] | null) ??
                            current.servers,
                        updatedAt: Date.now(),
                        failing: false,
                    };
                });
                next = Math.max(0, INTERVAL_MS - (Date.now() - started));
            } catch (error) {
                if (stopped) {
                    return;
                }

                next = RETRY_MS;
                setHeld((current) => ({ ...current, failing: true }));

                if (!(error instanceof DOMException)) {
                    console.warn(error);
                }
            }

            if (!stopped) {
                timer = setTimeout(ask, next);
            }
        };

        void ask();

        return () => {
            stopped = true;
            clearTimeout(timer);
            controller?.abort();
        };
    }, [team, minutes, window, paused, visible]);

    // Until the new window's first answer, show nothing of the old one.
    if (held.window !== window) {
        return {
            ...held,
            seconds: [],
            events: [],
            to: null,
            updatedAt: null,
        };
    }

    return held;
}
