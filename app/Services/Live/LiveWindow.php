<?php

namespace App\Services\Live;

use App\Models\Project;
use App\Models\Team;
use App\Services\RollupWriter;
use App\Support\TrafficSource;
use Carbon\CarbonInterface;

/**
 * The last hour of every app, second by second, for the live page.
 *
 * The ingest drain folds each batch in here as it stores it: per-second
 * counters in one hash per app and minute, and the newest events of each
 * team in a capped list. The page reads only these, never the database, so
 * it can ask every second.
 */
class LiveWindow
{
    /**
     * Counter fields per second: requests, 4xx, 5xx, summed request
     * duration, exceptions, job attempts and failures, queries and outgoing
     * requests. Latency buckets are `l0`..`l12`, indexed like
     * RollupWriter::LATENCY_BOUNDARIES with the last open-ended.
     */
    public const METRICS = ['r', 'e4', 'e5', 'd', 'x', 'j', 'jf', 'q', 'o'];

    /**
     * Record types that appear in the event list.
     */
    public const EVENT_TYPES = ['request', 'exception', 'job-attempt', 'command', 'scheduled-task', 'mail', 'notification'];

    /**
     * Windows the page offers, in minutes.
     */
    public const WINDOWS = [5, 15, 30, 60];

    /**
     * Seconds a later poll asks for again, so counts that arrive after the
     * second was first read (the drain runs a moment behind) still land.
     */
    public const OVERLAP_SECONDS = 30;

    /**
     * Counters outlive the longest window by a few minutes.
     */
    private const TTL = 3900;

    private const EVENTS_KEPT = 300;

    private const TEXT_LIMIT = 300;

    public function __construct(
        private LiveStore $store,
        private RollupWriter $rollups,
    ) {}

    /**
     * Folds a stored batch into the live counters and the team's events.
     *
     * @param  list<array{type: string, payload: array<string, mixed>, created_at: CarbonInterface}>  $batch
     */
    public function record(Project $project, array $batch): void
    {
        $counters = [];
        $events = [];

        foreach ($batch as $entry) {
            $type = $entry['type'];
            $payload = $entry['payload'];
            $at = $entry['created_at'];
            $deltas = $this->rollups->deltasFor($type, $payload);
            $fields = $this->fieldsFor($type, $deltas);

            if ($fields !== []) {
                $second = $at->getTimestamp();
                $key = $this->counterKey($project->id, $second - $second % 60);

                foreach ($fields as $metric => $amount) {
                    $field = ($second % 60).'.'.$metric;
                    $counters[$key][$field] = ($counters[$key][$field] ?? 0) + $amount;
                }
            }

            if (in_array($type, self::EVENT_TYPES, true)) {
                $events[] = $this->eventFor($project, $type, $payload, $deltas, $at);
            }
        }

        $this->store->increment($counters, self::TTL);

        if ($events !== []) {
            $last = $this->store->nextIds($this->sequenceKey($project->team_id), count($events), self::TTL);
            $first = $last - count($events) + 1;

            $this->store->prepend(
                $this->eventsKey($project->team_id),
                array_map(
                    fn (array $event, int $index) => json_encode(['id' => $first + $index, ...$event], JSON_INVALID_UTF8_SUBSTITUTE),
                    $events,
                    array_keys($events),
                ),
                self::EVENTS_KEPT,
                self::TTL,
            );
        }
    }

    /**
     * The team's seconds from $since (less the overlap) or the start of the
     * window up to now, and its events newer than $after.
     *
     * Each second is one row per app with only its non-zero counters.
     *
     * @param  list<int>  $projectIds
     * @return array{from: int, to: int, seconds: list<array<string, int|array<int, int>>>, events: list<array<string, mixed>>}
     */
    public function read(Team $team, array $projectIds, int $minutes, ?int $since = null, ?int $after = null): array
    {
        $to = now()->getTimestamp();
        $from = $to - $minutes * 60 + 1;

        if ($since !== null) {
            $from = max($from, min($since, $to) - self::OVERLAP_SECONDS);
        }

        $keys = [];

        foreach ($projectIds as $projectId) {
            for ($minute = $from - $from % 60; $minute <= $to; $minute += 60) {
                $keys[$this->counterKey($projectId, $minute)] = [$projectId, $minute];
            }
        }

        $rows = [];

        foreach ($this->store->counters(array_keys($keys)) as $key => $fields) {
            [$projectId, $minute] = $keys[$key];

            foreach ($fields as $field => $amount) {
                [$offset, $metric] = explode('.', $field, 2) + [1 => ''];
                $t = $minute + (int) $offset;

                if ($t < $from || $t > $to || $amount === 0) {
                    continue;
                }

                $row = &$rows[$t.'.'.$projectId];
                $row ??= ['t' => $t, 'p' => $projectId];

                if ($metric[0] === 'l') {
                    $row['l'][(int) substr($metric, 1)] = $amount;
                } else {
                    $row[$metric] = $amount;
                }

                unset($row);
            }
        }

        usort($rows, fn (array $a, array $b) => $a['t'] <=> $b['t'] ?: $a['p'] <=> $b['p']);

        return [
            'from' => $from,
            'to' => $to,
            'seconds' => array_values($rows),
            'events' => $this->events($team, $after),
        ];
    }

    /**
     * The team's newest events, newest first, only those after $after.
     *
     * @return list<array<string, mixed>>
     */
    private function events(Team $team, ?int $after): array
    {
        $events = [];

        foreach ($this->store->newest($this->eventsKey($team->id), self::EVENTS_KEPT) as $raw) {
            $event = json_decode($raw, true);

            if (! is_array($event)) {
                continue;
            }

            if ($after !== null && $event['id'] <= $after) {
                break;
            }

            $events[] = $event;
        }

        return $events;
    }

    /**
     * @param  array<string, float|int|null>  $deltas
     * @return array<string, int>
     */
    private function fieldsFor(string $type, array $deltas): array
    {
        $fields = match ($type) {
            'request' => array_filter([
                'r' => 1,
                'e4' => (int) ($deltas['client_error_count'] ?? 0),
                'e5' => (int) ($deltas['server_error_count'] ?? 0),
            ]),
            'exception' => ['x' => 1],
            'job-attempt' => array_filter(['j' => 1, 'jf' => (int) ($deltas['server_error_count'] ?? 0)]),
            'query' => ['q' => 1],
            'outgoing-request' => ['o' => 1],
            default => [],
        };

        if ($type === 'request' && isset($deltas['sum_duration'])) {
            $fields['d'] = (int) round((float) $deltas['sum_duration']);
            $fields['l'.$this->latencyIndex((float) $deltas['sum_duration'])] = 1;
        }

        return $fields;
    }

    private function latencyIndex(float $duration): int
    {
        foreach (RollupWriter::LATENCY_BOUNDARIES as $index => $boundary) {
            if ($duration <= $boundary) {
                return $index;
            }
        }

        return count(RollupWriter::LATENCY_BOUNDARIES);
    }

    /**
     * One line of the event list: what happened, where, and how it ended.
     *
     * @param  array<string, mixed>  $payload
     * @param  array<string, float|int|null>  $deltas
     * @return array<string, mixed>
     */
    private function eventFor(Project $project, string $type, array $payload, array $deltas, CarbonInterface $at): array
    {
        [$label, $detail] = $this->rollups->groupLabelsFor($type, $payload);

        if ($type === 'request') {
            $detail = $this->requestPath($payload) ?? $detail;
        }

        $status = $payload['status_code'] ?? $payload['exit_code'] ?? null;

        return [
            'at' => round((float) $at->format('U.u'), 3),
            'p' => $project->id,
            'type' => $type,
            'label' => $this->clip($label),
            'detail' => $this->clip($detail),
            'status' => is_numeric($status) ? (int) $status : (is_string($payload['status'] ?? null) ? $payload['status'] : null),
            'tone' => match (true) {
                ($deltas['server_error_count'] ?? 0) > 0 => 'error',
                ($deltas['client_error_count'] ?? 0) > 0 => 'warn',
                default => null,
            },
            'duration' => isset($deltas['sum_duration']) ? (int) round((float) $deltas['sum_duration']) : null,
            'source' => $type === 'request' ? TrafficSource::forPayload($payload) : null,
        ];
    }

    /**
     * The path a request asked for, without its query string, which may
     * carry tokens.
     *
     * @param  array<string, mixed>  $payload
     */
    private function requestPath(array $payload): ?string
    {
        foreach (['path', 'url', 'uri'] as $key) {
            $value = $payload[$key] ?? null;

            if (is_string($value) && $value !== '') {
                $path = parse_url($value, PHP_URL_PATH);

                return is_string($path) && $path !== '' ? $path : '/';
            }
        }

        return null;
    }

    private function clip(?string $text): ?string
    {
        return $text === null ? null : mb_substr($text, 0, self::TEXT_LIMIT);
    }

    private function counterKey(int $projectId, int $minute): string
    {
        return "laraowl:live:p{$projectId}:{$minute}";
    }

    private function eventsKey(int $teamId): string
    {
        return "laraowl:live:t{$teamId}:events";
    }

    private function sequenceKey(int $teamId): string
    {
        return "laraowl:live:t{$teamId}:seq";
    }
}
