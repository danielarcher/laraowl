<?php

use App\Models\Project;
use App\Services\IngestBuffer;
use Opentelemetry\Proto\Collector\Trace\V1\ExportTraceServiceRequest;
use Opentelemetry\Proto\Common\V1\AnyValue;
use Opentelemetry\Proto\Common\V1\KeyValue;
use Opentelemetry\Proto\Resource\V1\Resource;
use Opentelemetry\Proto\Trace\V1\ResourceSpans;
use Opentelemetry\Proto\Trace\V1\ScopeSpans;
use Opentelemetry\Proto\Trace\V1\Span;
use Opentelemetry\Proto\Trace\V1\Span\Event;
use Opentelemetry\Proto\Trace\V1\Span\SpanKind;
use Opentelemetry\Proto\Trace\V1\Status;
use Opentelemetry\Proto\Trace\V1\Status\StatusCode;

/*
 * Apps on Laravel for Rust report through OpenTelemetry: OTLP over HTTP,
 * protobuf by default. The spans here are shaped as its exporter sends them
 * (its `target` attribute, then OpenTelemetry's semantic conventions): a
 * page with its queries, a cache read and an outgoing request; a job that
 * failed after logging an error; a command; and a tick, which stays out.
 */

/**
 * @param  array<string, string|int|bool>  $values
 * @return list<KeyValue>
 */
function otlpAttributes(array $values): array
{
    return array_map(fn (string $key, string|int|bool $value) => new KeyValue(['key' => $key, 'value' => new AnyValue(match (true) {
        is_int($value) => ['int_value' => $value],
        is_bool($value) => ['bool_value' => $value],
        default => ['string_value' => $value],
    })]), array_keys($values), $values);
}

/**
 * @param  array<string, string|int|bool>  $attributes
 * @param  array{0: string, 1: string}|null  $error  error.type and the description
 * @param  list<Event>  $events
 */
function otlpSpan(string $id, ?string $parent, string $name, int $startMs, int $endMs, array $attributes, int $kind = SpanKind::SPAN_KIND_INTERNAL, ?array $error = null, array $events = []): Span
{
    return new Span([
        'trace_id' => hex2bin(str_repeat('ab', 16)),
        'span_id' => hex2bin(str_pad($id, 16, '0', STR_PAD_LEFT)),
        'parent_span_id' => $parent ? hex2bin(str_pad($parent, 16, '0', STR_PAD_LEFT)) : '',
        'name' => $name,
        'kind' => $kind,
        'start_time_unix_nano' => otlpNanos($startMs),
        'end_time_unix_nano' => otlpNanos($endMs),
        'attributes' => otlpAttributes($error ? [...$attributes, 'error.type' => $error[0]] : $attributes),
        'status' => new Status($error ? ['code' => StatusCode::STATUS_CODE_ERROR, 'message' => $error[1]] : []),
        'events' => $events,
    ]);
}

function otlpNanos(int $ms): int
{
    return 1_766_000_000_000_000_000 + $ms * 1_000_000;
}

function laravelRustExport(): ExportTraceServiceRequest
{
    $query = fn (string $table) => ['target' => 'laravel::db', 'db.system.name' => 'sqlite', 'db.operation.name' => 'SELECT', 'db.collection.name' => $table, 'db.query.text' => "select * from {$table} where hero_id = ?"];
    $failure = new Event([
        'name' => 'the share card failed',
        'time_unix_nano' => otlpNanos(440),
        'attributes' => otlpAttributes(['level' => 'ERROR', 'target' => 'app::jobs', 'hero' => 'eirlys']),
    ]);

    $spans = [
        otlpSpan('1', null, 'GET /heroes/{hero}', 0, 120, [
            'target' => 'laravel::request', 'http.request.method' => 'GET', 'url.path' => '/heroes/eirlys', 'url.scheme' => 'https',
            'http.route' => '/heroes/{hero}', 'http.response.status_code' => 200, 'client.address' => '203.0.113.9',
            'user_agent.original' => 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'server.address' => 'app.test', 'user.id' => '42',
            'user.full_name' => 'Ada Lovelace', 'user.email' => 'ada@example.com',
        ], SpanKind::SPAN_KIND_SERVER),
        otlpSpan('2', '1', 'SELECT heroes', 2, 4, $query('heroes'), SpanKind::SPAN_KIND_CLIENT),
        otlpSpan('3', '1', 'SELECT ratings', 5, 110, $query('ratings'), SpanKind::SPAN_KIND_CLIENT),
        otlpSpan('4', '1', 'cache.get', 1, 2, ['target' => 'laravel::cache', 'cache.store' => 'database', 'cache.key' => 'settings', 'cache.hit' => true], SpanKind::SPAN_KIND_CLIENT),
        otlpSpan('5', '1', 'GET', 20, 60, [
            'target' => 'laravel::http::client', 'http.request.method' => 'GET', 'url.full' => 'https://api.example.com/v1/items?key=REDACTED',
            'server.address' => 'api.example.com', 'http.response.status_code' => 200,
        ], SpanKind::SPAN_KIND_CLIENT),
        otlpSpan('6', null, 'App\\Jobs\\RenderShareCard', 200, 450, [
            'target' => 'laravel::queue', 'job' => 'App\\Jobs\\RenderShareCard', 'attempt' => 2, 'messaging.system' => 'database',
            'messaging.operation.type' => 'process', 'messaging.destination.name' => 'default', 'messaging.message.id' => 'job-7',
        ], SpanKind::SPAN_KIND_CONSUMER, ['_OTHER', 'the font is missing'], [$failure]),
        otlpSpan('7', null, 'analytics:rollup', 500, 900, ['target' => 'laravel::console', 'command' => 'analytics:rollup', 'process.exit.code' => 0]),
        otlpSpan('8', null, 'page-views', 950, 952, ['target' => 'laravel::tick', 'tick' => 'page-views']),
        otlpSpan('9', '8', 'INSERT page_views', 950, 951, ['target' => 'laravel::db', 'db.system.name' => 'sqlite', 'db.operation.name' => 'INSERT', 'db.query.text' => 'insert into page_views values (?)'], SpanKind::SPAN_KIND_CLIENT),
    ];

    return new ExportTraceServiceRequest(['resource_spans' => [new ResourceSpans([
        'resource' => new Resource(['attributes' => otlpAttributes(['service.name' => 'fastidious-lr', 'host.name' => 'fastidious-new', 'service.version' => '5cba1e5'])]),
        'scope_spans' => [new ScopeSpans(['spans' => $spans])],
    ])]]);
}

function postOtlp(?string $token, string $body, string $contentType = 'application/x-protobuf')
{
    return test()->call('POST', '/api/otlp/v1/traces', server: array_filter([
        'CONTENT_TYPE' => $contentType,
        'HTTP_X_LARAOWL_TOKEN' => $token,
    ]), content: $body);
}

test('a Laravel for Rust export is stored as its requests, jobs and commands, with their failures', function () {
    $project = Project::factory()->create();

    postOtlp($project->api_token, laravelRustExport()->serializeToString())
        ->assertOk()
        ->assertHeader('Content-Type', 'application/x-protobuf');

    $records = $project->records()->orderBy('id')->get()->groupBy('type');

    expect($project->records()->orderBy('id')->pluck('type')->all())
        ->toBe(['request', 'user', 'query', 'outgoing-request', 'job-attempt', 'exception', 'log', 'command']);

    expect($records['request'][0]->payload)->toMatchArray([
        'method' => 'GET',
        'url' => 'https://app.test/heroes/eirlys',
        'route_path' => '/heroes/{hero}',
        'status_code' => 200,
        'duration' => 120_000,
        'ip' => '203.0.113.9',
        'user' => '42',
        'queries' => 2,
        'cache_events' => 1,
        'outgoing_requests' => 1,
        'server' => 'fastidious-new',
        'deploy' => '5cba1e5',
        'trace_id' => str_repeat('ab', 16),
    ])->and($records['request'][0]->payload['headers'])->toContain('Firefox/140.0');

    expect($records['user'][0]->payload)->toMatchArray(['id' => '42', 'name' => 'Ada Lovelace', 'username' => 'ada@example.com']);

    expect($records['query'][0]->payload)->toMatchArray([
        'sql' => 'select * from ratings where hero_id = ?',
        'duration' => 105_000,
        'execution_source' => 'request',
        'execution_id' => '0000000000000001',
        'user' => '42',
    ]);

    expect($records['job-attempt'][0]->payload)->toMatchArray(['name' => 'App\\Jobs\\RenderShareCard', 'status' => 'failed', 'attempt' => 2, 'queue' => 'default', 'job_id' => 'job-7', 'logs' => 1])
        ->and($records['exception'][0]->payload)->toMatchArray(['class' => 'Error', 'message' => 'the font is missing', 'file' => 'App\\Jobs\\RenderShareCard', 'execution_source' => 'job'])
        ->and($records['log'][0]->payload)->toMatchArray(['level' => 'error', 'message' => 'the share card failed', 'execution_source' => 'job'])
        ->and(json_decode($records['log'][0]->payload['context'], true))->toBe(['hero' => 'eirlys'])
        ->and($records['command'][0]->payload)->toMatchArray(['name' => 'analytics:rollup', 'exit_code' => 0, 'duration' => 400_000]);

    expect($project->issues()->count())->toBe(1);
});

test('queries under the slow mark are counted but not kept', function () {
    config(['laraowl.otlp.slow_query_ms' => 1_000]);
    $project = Project::factory()->create();

    postOtlp($project->api_token, laravelRustExport()->serializeToString())->assertOk();

    expect($project->records()->where('type', 'query')->count())->toBe(0)
        ->and($project->records()->where('type', 'request')->sole()->payload['queries'])->toBe(2);
});

test('the JSON encoding of OTLP is accepted too', function () {
    $project = Project::factory()->create();

    postOtlp($project->api_token, laravelRustExport()->serializeToJsonString(), 'application/json')
        ->assertOk()
        ->assertHeader('Content-Type', 'application/json');

    expect($project->records()->where('type', 'request')->count())->toBe(1);
});

test('an export without a valid token is turned away, and nothing is buffered', function (?string $token) {
    postOtlp($token, laravelRustExport()->serializeToString())->assertStatus(401);

    expect(app(IngestBuffer::class)->size())->toBe(0);
})->with(['missing' => [null], 'unknown' => ['not-a-token']]);

test('a body that is not an OTLP export is refused', function () {
    $project = Project::factory()->create();

    postOtlp($project->api_token, 'not protobuf at all')->assertStatus(400);

    expect($project->records()->count())->toBe(0);
});
