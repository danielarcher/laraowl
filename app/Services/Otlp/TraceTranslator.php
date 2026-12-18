<?php

namespace App\Services\Otlp;

use Opentelemetry\Proto\Collector\Trace\V1\ExportTraceServiceRequest;
use Opentelemetry\Proto\Common\V1\AnyValue;
use Opentelemetry\Proto\Common\V1\KeyValue;
use Opentelemetry\Proto\Trace\V1\Span;
use Opentelemetry\Proto\Trace\V1\Span\SpanKind;
use Opentelemetry\Proto\Trace\V1\Status\StatusCode;

/**
 * Turns an OpenTelemetry trace export (OTLP) into LaraOwl records, in the
 * shapes laraowl/client sends. Each request, command, scheduled task and job
 * attempt becomes a record, with the queries, cache calls, outgoing requests
 * and mail beneath it counted on it. Outgoing requests and slow queries are
 * also kept as records of their own; a failed span becomes an exception, a
 * warning or error logged inside a span becomes a log, and a signed-in user a
 * request or job names (`user.full_name`, `user.email`) becomes a user record,
 * once an export.
 *
 * Spans are read by the conventions Laravel for Rust exports: its `target`
 * attribute says what a span is, the rest follows OpenTelemetry's semantic
 * conventions. Any other SDK's server spans still count as requests.
 */
class TraceTranslator
{
    /**
     * @return list<array<string, mixed>>
     */
    public function translate(ExportTraceServiceRequest $export): array
    {
        $records = [];

        foreach ($export->getResourceSpans() as $resourceSpans) {
            $resource = $this->attributes($resourceSpans->getResource()?->getAttributes() ?? []);
            $spans = [];

            foreach ($resourceSpans->getScopeSpans() as $scopeSpans) {
                foreach ($scopeSpans->getSpans() as $span) {
                    $spans[bin2hex($span->getSpanId())] = $span;
                }
            }

            array_push($records, ...$this->translateSpans($spans, [
                'deploy' => (string) ($resource['service.version'] ?? ''),
                'server' => (string) ($resource['host.name'] ?? $resource['service.name'] ?? ''),
            ]));
        }

        return $records;
    }

    /**
     * @param  array<string, Span>  $spans  by span id
     * @param  array{deploy: string, server: string}  $origin
     * @return list<array<string, mixed>>
     */
    private function translateSpans(array $spans, array $origin): array
    {
        $attributes = array_map(fn (Span $span) => $this->attributes($span->getAttributes()), $spans);
        $kinds = array_map(fn (string $id) => $this->kind($spans[$id], $attributes[$id]), array_combine(array_keys($spans), array_keys($spans)));
        $owners = [];
        $counts = [];

        foreach ($spans as $id => $span) {
            if ($kinds[$id] !== null) {
                continue;
            }

            $owner = $owners[$id] = $this->owner($id, $spans, $kinds);
            $tally = $this->tally($attributes[$id], $span);

            if ($owner !== null && $tally !== null) {
                $counts[$owner][$tally] = ($counts[$owner][$tally] ?? 0) + 1;
            }
        }

        $records = [];
        $users = [];

        foreach ($spans as $id => $span) {
            $own = $attributes[$id];
            $owner = $kinds[$id] !== null ? $id : ($owners[$id] ?? null);
            $execution = $this->execution($owner, $spans, $kinds, $attributes, $origin);

            if (in_array($kinds[$id], ['request', 'command', 'scheduled-task', 'job-attempt'], true)) {
                $records[] = $this->executionRecord($kinds[$id], $span, $own, $counts[$id] ?? [], $execution);
            }

            if (in_array($kinds[$id], ['request', 'job-attempt'], true) && ($user = $this->userRecord($span, $own)) !== null && ! isset($users[$user['id']])) {
                $records[] = $users[$user['id']] = $user;
            }

            if ($kinds[$id] === null && isset($own['url.full'])) {
                $records[] = $this->outgoingRequest($span, $own, $execution);
            }

            if ($kinds[$id] === null && $this->isQuery($own) && $this->duration($span) >= config('laraowl.otlp.slow_query_ms') * 1000) {
                $records[] = $this->query($span, $own, $execution);
            }

            if ($kinds[$id] !== null && $this->failed($span)) {
                $records[] = $this->exception($span, $own, $execution);
            }

            foreach ($span->getEvents() as $event) {
                $fields = $this->attributes($event->getAttributes());
                $level = $this->logLevel($fields['level'] ?? null);

                if ($level !== null) {
                    $records[] = $this->log($event->getName(), (int) $event->getTimeUnixNano(), $level, $fields, $execution);
                }
            }
        }

        return $records;
    }

    /**
     * What a span is as LaraOwl sees it: an execution (which owns the spans
     * beneath it) or null for the work done inside one.
     *
     * @param  array<string, mixed>  $attributes
     */
    private function kind(Span $span, array $attributes): ?string
    {
        return match ($attributes['target'] ?? null) {
            'laravel::request' => 'request',
            'laravel::console' => 'command',
            'laravel::schedule' => 'scheduled-task',
            'laravel::queue' => ($attributes['messaging.operation.type'] ?? null) === 'process' ? 'job-attempt' : null,
            'laravel::tick', 'laravel::workflow' => 'background',
            default => match (true) {
                $span->getName() === 'background' && ! $span->getParentSpanId() => 'background',
                $span->getKind() === SpanKind::SPAN_KIND_SERVER => 'request',
                default => null,
            },
        };
    }

    /**
     * The execution a span ran in: its nearest ancestor in this export that
     * is one.
     *
     * @param  array<string, Span>  $spans
     * @param  array<string, ?string>  $kinds
     */
    private function owner(string $id, array $spans, array $kinds): ?string
    {
        for ($hops = 0, $parent = bin2hex($spans[$id]->getParentSpanId()); $parent !== '' && $hops < 64; $hops++) {
            if (! isset($spans[$parent])) {
                return null;
            }

            if ($kinds[$parent] !== null) {
                return $parent;
            }

            $parent = bin2hex($spans[$parent]->getParentSpanId());
        }

        return null;
    }

    /**
     * Which of the execution's counters a span adds to.
     *
     * @param  array<string, mixed>  $attributes
     */
    private function tally(array $attributes, Span $span): ?string
    {
        return match (true) {
            $this->isQuery($attributes) => 'queries',
            isset($attributes['url.full']) => 'outgoing_requests',
            ($attributes['target'] ?? null) === 'laravel::cache' || isset($attributes['cache.store']) => 'cache_events',
            $span->getName() === 'mail.send' => 'mail',
            $span->getName() === 'sms.send' => 'notifications',
            default => null,
        };
    }

    /**
     * The fields every record made inside an execution carries.
     *
     * @param  array<string, Span>  $spans
     * @param  array<string, ?string>  $kinds
     * @param  array<string, array<string, mixed>>  $attributes
     * @param  array{deploy: string, server: string}  $origin
     * @return array<string, mixed>
     */
    private function execution(?string $owner, array $spans, array $kinds, array $attributes, array $origin): array
    {
        $span = $owner !== null ? $spans[$owner] : null;

        return [
            ...$origin,
            'execution_source' => match ($owner !== null ? $kinds[$owner] : null) {
                'request' => 'request',
                'command' => 'command',
                'scheduled-task' => 'schedule',
                'job-attempt' => 'job',
                default => '',
            },
            'execution_id' => $owner ?? '',
            'execution_preview' => $span?->getName() ?? '',
            'execution_stage' => 'action',
            'user' => $owner !== null ? $this->user($attributes[$owner]) : null,
        ];
    }

    /**
     * @param  array<string, mixed>  $attributes
     * @param  array<string, int>  $counts
     * @param  array<string, mixed>  $execution
     * @return array<string, mixed>
     */
    private function executionRecord(string $kind, Span $span, array $attributes, array $counts, array $execution): array
    {
        $duration = $this->duration($span);
        $failed = $this->failed($span);
        $common = [
            'v' => 1,
            't' => $kind,
            'timestamp' => $this->seconds((int) $span->getStartTimeUnixNano()),
            'deploy' => $execution['deploy'],
            'server' => $execution['server'],
            'trace_id' => bin2hex($span->getTraceId()),
        ];
        $work = [
            'exceptions' => $failed ? 1 : 0,
            'logs' => $this->loggedLines($span),
            'queries' => $counts['queries'] ?? 0,
            'lazy_loads' => 0,
            'jobs_queued' => 0,
            'mail' => $counts['mail'] ?? 0,
            'notifications' => $counts['notifications'] ?? 0,
            'outgoing_requests' => $counts['outgoing_requests'] ?? 0,
            'files_read' => 0,
            'files_written' => 0,
            'cache_events' => $counts['cache_events'] ?? 0,
            'hydrated_models' => 0,
            'peak_memory_usage' => 0,
            'exception_preview' => $failed ? $span->getStatus()?->getMessage() ?? '' : '',
            'context' => '',
        ];

        return match ($kind) {
            'request' => $this->request($span, $attributes, $common, $work, $duration),
            'command' => [
                ...$common,
                '_group' => hash('xxh128', $span->getName()),
                'class' => '',
                'name' => (string) ($attributes['command'] ?? $span->getName()),
                'command' => (string) ($attributes['command'] ?? $span->getName()),
                'exit_code' => (int) ($attributes['process.exit.code'] ?? ($failed ? 1 : 0)),
                'duration' => $duration,
                'bootstrap' => 0,
                'action' => $duration,
                'terminating' => 0,
                ...$work,
            ],
            'scheduled-task' => [
                ...$common,
                '_group' => hash('xxh128', $span->getName()),
                'name' => $span->getName(),
                'cron' => '',
                'timezone' => 'UTC',
                'repeat_seconds' => 0,
                'without_overlapping' => false,
                'on_one_server' => false,
                'run_in_background' => false,
                'even_in_maintenance_mode' => false,
                'status' => $failed ? 'failed' : 'processed',
                'duration' => $duration,
                ...$work,
            ],
            'job-attempt' => [
                ...$common,
                '_group' => hash('xxh128', $span->getName()),
                'user' => $this->user($attributes),
                'job_id' => (string) ($attributes['messaging.message.id'] ?? $attributes['id'] ?? ''),
                'attempt_id' => bin2hex($span->getSpanId()),
                'attempt' => (int) ($attributes['attempt'] ?? 1),
                'name' => (string) ($attributes['job'] ?? $span->getName()),
                'connection' => (string) ($attributes['messaging.system'] ?? $attributes['connection'] ?? ''),
                'queue' => (string) ($attributes['messaging.destination.name'] ?? $attributes['queue'] ?? ''),
                'status' => $failed ? 'failed' : 'processed',
                'duration' => $duration,
                ...$work,
            ],
        };
    }

    /**
     * @param  array<string, mixed>  $attributes
     * @param  array<string, mixed>  $common
     * @param  array<string, mixed>  $work
     * @return array<string, mixed>
     */
    private function request(Span $span, array $attributes, array $common, array $work, int $duration): array
    {
        $method = (string) ($attributes['http.request.method'] ?? strtok($span->getName(), ' '));
        $route = (string) ($attributes['http.route'] ?? $attributes['url.path'] ?? '/');
        $headers = array_filter([
            'user-agent' => isset($attributes['user_agent.original']) ? [(string) $attributes['user_agent.original']] : null,
            'host' => isset($attributes['server.address']) ? [(string) $attributes['server.address']] : null,
        ]);

        return [
            ...$common,
            '_group' => hash('xxh128', "{$method},,{$route}"),
            'user' => $this->user($attributes),
            'method' => $method,
            'url' => $this->url($attributes),
            'route_name' => '',
            'route_methods' => [$method],
            'route_domain' => '',
            'route_path' => $route,
            'route_action' => '',
            'ip' => (string) ($attributes['client.address'] ?? ''),
            'duration' => $duration,
            'status_code' => (int) ($attributes['http.response.status_code'] ?? 0),
            'request_size' => 0,
            'response_size' => 0,
            'bootstrap' => 0,
            'before_middleware' => 0,
            'action' => $duration,
            'render' => 0,
            'after_middleware' => 0,
            'sending' => 0,
            'terminating' => 0,
            ...$work,
            'headers' => json_encode((object) $headers, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE),
        ];
    }

    /**
     * @param  array<string, mixed>  $attributes
     * @param  array<string, mixed>  $execution
     * @return array<string, mixed>
     */
    private function outgoingRequest(Span $span, array $attributes, array $execution): array
    {
        $host = (string) ($attributes['server.address'] ?? parse_url((string) $attributes['url.full'], PHP_URL_HOST) ?? '');

        return [
            'v' => 1,
            't' => 'outgoing-request',
            'timestamp' => $this->seconds((int) $span->getStartTimeUnixNano()),
            '_group' => hash('xxh128', $host),
            'trace_id' => bin2hex($span->getTraceId()),
            ...$execution,
            'host' => $host,
            'method' => (string) ($attributes['http.request.method'] ?? $span->getName()),
            'url' => (string) $attributes['url.full'],
            'duration' => $this->duration($span),
            'request_size' => 0,
            'response_size' => 0,
            'status_code' => (int) ($attributes['http.response.status_code'] ?? 0),
        ];
    }

    /**
     * @param  array<string, mixed>  $attributes
     * @param  array<string, mixed>  $execution
     * @return array<string, mixed>
     */
    private function query(Span $span, array $attributes, array $execution): array
    {
        $connection = (string) ($attributes['db.system.name'] ?? $attributes['db.system'] ?? '');
        $sql = (string) ($attributes['db.query.text'] ?? $attributes['db.statement'] ?? $span->getName());

        return [
            'v' => 1,
            't' => 'query',
            'timestamp' => $this->seconds((int) $span->getStartTimeUnixNano()),
            '_group' => hash('xxh128', "{$connection},{$sql}"),
            'trace_id' => bin2hex($span->getTraceId()),
            ...$execution,
            'sql' => $sql,
            'file' => '',
            'line' => 0,
            'duration' => $this->duration($span),
            'connection' => $connection,
            'connection_type' => '',
        ];
    }

    /**
     * A failed execution, as the exception it ended with. The error's type
     * and where it happened group it; the description is its message.
     *
     * @param  array<string, mixed>  $attributes
     * @param  array<string, mixed>  $execution
     * @return array<string, mixed>
     */
    private function exception(Span $span, array $attributes, array $execution): array
    {
        $type = (string) ($attributes['error.type'] ?? 'Error');
        $class = $type === '_OTHER' ? 'Error' : $type;

        return [
            'v' => 3,
            't' => 'exception',
            'timestamp' => $this->seconds((int) $span->getEndTimeUnixNano()),
            '_group' => hash('xxh128', "{$class},{$type},{$span->getName()},0"),
            'trace_id' => bin2hex($span->getTraceId()),
            ...$execution,
            'class' => $class,
            'file' => $span->getName(),
            'line' => 0,
            'message' => $span->getStatus()?->getMessage() ?: $type,
            'code' => $type,
            'trace' => '[]',
            'handled' => false,
            'php_version' => '',
            'laravel_version' => '',
        ];
    }

    /**
     * @param  array<string, mixed>  $fields
     * @param  array<string, mixed>  $execution
     * @return array<string, mixed>
     */
    private function log(string $message, int $nanos, string $level, array $fields, array $execution): array
    {
        unset($fields['level'], $fields['target']);

        return [
            'v' => 1,
            't' => 'log',
            'timestamp' => $this->seconds($nanos),
            'trace_id' => '',
            ...$execution,
            'level' => $level,
            'message' => $message,
            'context' => json_encode((object) $fields, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE),
            'extra' => '{}',
        ];
    }

    /**
     * Only warnings and errors are kept as logs; a request's own line and
     * other informational ones stay out.
     */
    private function logLevel(mixed $level): ?string
    {
        return match (strtoupper((string) $level)) {
            'WARN', 'WARNING' => 'warning',
            'ERROR' => 'error',
            default => null,
        };
    }

    private function loggedLines(Span $span): int
    {
        $lines = 0;

        foreach ($span->getEvents() as $event) {
            $lines += $this->logLevel($this->attributes($event->getAttributes())['level'] ?? null) !== null ? 1 : 0;
        }

        return $lines;
    }

    /**
     * @param  array<string, mixed>  $attributes
     */
    private function isQuery(array $attributes): bool
    {
        $system = $attributes['db.system.name'] ?? $attributes['db.system'] ?? null;

        return $system !== null && $system !== 'redis';
    }

    /**
     * @param  array<string, mixed>  $attributes
     */
    private function user(array $attributes): ?string
    {
        $user = $attributes['user.id'] ?? $attributes['enduser.id'] ?? null;

        return $user === null || $user === '' ? null : (string) $user;
    }

    /**
     * The signed-in user as laraowl/client describes them, when the span
     * names them as well as giving their id.
     *
     * @param  array<string, mixed>  $attributes
     * @return array{v: int, t: string, timestamp: float, id: string, name: string, username: string}|null
     */
    private function userRecord(Span $span, array $attributes): ?array
    {
        $id = $this->user($attributes);
        $name = $attributes['user.full_name'] ?? $attributes['user.name'] ?? null;
        $username = $attributes['user.email'] ?? $attributes['user.name'] ?? null;

        if ($id === null || ($name === null && $username === null)) {
            return null;
        }

        return [
            'v' => 1,
            't' => 'user',
            'timestamp' => $this->seconds((int) $span->getStartTimeUnixNano()),
            'id' => $id,
            'name' => (string) ($name ?? ''),
            'username' => (string) ($username ?? ''),
        ];
    }

    /**
     * @param  array<string, mixed>  $attributes
     */
    private function url(array $attributes): string
    {
        $path = (string) ($attributes['url.path'] ?? '/');
        $query = isset($attributes['url.query']) && $attributes['url.query'] !== '' ? '?'.$attributes['url.query'] : '';

        if (isset($attributes['url.full'])) {
            return (string) $attributes['url.full'];
        }

        return isset($attributes['server.address'])
            ? ($attributes['url.scheme'] ?? 'https').'://'.$attributes['server.address'].$path.$query
            : $path.$query;
    }

    private function failed(Span $span): bool
    {
        return $span->getStatus()?->getCode() === StatusCode::STATUS_CODE_ERROR;
    }

    /**
     * A span's length in microseconds, the unit of every LaraOwl duration.
     */
    private function duration(Span $span): int
    {
        return max(0, intdiv((int) $span->getEndTimeUnixNano() - (int) $span->getStartTimeUnixNano(), 1000));
    }

    private function seconds(int $nanos): float
    {
        return $nanos / 1_000_000_000;
    }

    /**
     * @param  iterable<KeyValue>  $attributes
     * @return array<string, mixed>
     */
    private function attributes(iterable $attributes): array
    {
        $values = [];

        foreach ($attributes as $attribute) {
            $values[$attribute->getKey()] = $this->value($attribute->getValue());
        }

        return $values;
    }

    private function value(?AnyValue $value): mixed
    {
        return match ($value?->getValue()) {
            'string_value' => $value->getStringValue(),
            'int_value' => (int) $value->getIntValue(),
            'bool_value' => $value->getBoolValue(),
            'double_value' => $value->getDoubleValue(),
            default => null,
        };
    }
}
