<?php

use App\Enums\TeamRole;
use App\Models\Project;
use App\Models\Record;
use App\Models\Server;
use App\Models\ServerMetric;
use App\Models\Team;
use App\Models\User;
use App\Services\IngestService;
use App\Services\Live\LiveStore;
use Carbon\CarbonInterface;
use Illuminate\Support\Carbon;
use Inertia\Testing\AssertableInertia as Assert;

/**
 * @return array{0: User, 1: Team, 2: Project}
 */
function liveTeam(): array
{
    $team = Team::factory()->create();
    $user = User::factory()->create();
    $team->members()->attach($user, ['role' => TeamRole::Member->value]);

    return [$user, $team, Project::factory()->create(['team_id' => $team->id, 'name' => 'Shop'])];
}

/**
 * @return array<string, mixed>
 */
function liveRequest(int $status = 200, int $duration = 40_000, string $url = 'https://shop.test/cart'): array
{
    return [
        't' => 'request',
        'method' => 'GET',
        'url' => $url,
        'route_path' => '/cart',
        'status_code' => $status,
        'duration' => $duration,
        'headers' => json_encode(['user-agent' => ['Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0']]),
    ];
}

function ingestAt(Project $project, array $records, CarbonInterface $at): void
{
    app(IngestService::class)->ingest($project, $records, array_fill(0, count($records), $at));
}

beforeEach(function () {
    $this->travelTo(Carbon::parse('2026-12-18 12:00:30'));
});

test('the live data counts each second per app and lists the newest events first', function () {
    [$user, $team, $project] = liveTeam();

    ingestAt($project, [liveRequest(), liveRequest(500, 2_000_000)], now()->subSeconds(5));
    ingestAt($project, [
        ['t' => 'exception', 'class' => 'RuntimeException', 'message' => 'Payment failed'],
        ['t' => 'job-attempt', 'name' => 'SendInvoice', 'status' => 'failed', 'duration' => 1000],
        ['t' => 'query', 'sql' => 'select 1', 'duration' => 100],
    ], now()->subSeconds(2));

    $response = $this->actingAs($user)
        ->getJson(route('live.data', ['current_team' => $team->slug, 'minutes' => 5]))
        ->assertOk()
        ->assertHeader('Cache-Control', 'no-store, private');

    $seconds = collect($response->json('seconds'))->keyBy('t');
    $first = $seconds[now()->subSeconds(5)->getTimestamp()];
    $second = $seconds[now()->subSeconds(2)->getTimestamp()];

    expect($response->json('from'))->toBe(now()->getTimestamp() - 299)
        ->and($response->json('to'))->toBe(now()->getTimestamp())
        ->and($seconds)->toHaveCount(2)
        ->and($first)->toMatchArray(['p' => $project->id, 'r' => 2, 'e5' => 1, 'd' => 2_040_000])
        ->and($first['l'])->toBe([4 => 1, 9 => 1])
        ->and($second)->toMatchArray(['x' => 1, 'j' => 1, 'jf' => 1, 'q' => 1])
        ->and($second)->not->toHaveKey('r');

    expect(collect($response->json('events'))->pluck('type')->all())
        ->toBe(['job-attempt', 'exception', 'request', 'request'])
        ->and($response->json('events.0'))->toMatchArray(['label' => 'SendInvoice', 'tone' => 'error', 'p' => $project->id])
        ->and($response->json('events.1'))->toMatchArray(['label' => 'RuntimeException', 'detail' => 'Payment failed'])
        ->and($response->json('events.2'))->toMatchArray(['label' => 'GET', 'detail' => '/cart', 'status' => 500, 'tone' => 'error', 'duration' => 2_000_000, 'source' => 'human']);
});

test('a later ask gets the seconds since the last one, with an overlap, and only new events', function () {
    [$user, $team, $project] = liveTeam();

    ingestAt($project, [liveRequest()], now()->subSeconds(100));
    ingestAt($project, [liveRequest()], now()->subSeconds(20));

    $first = $this->actingAs($user)
        ->getJson(route('live.data', ['current_team' => $team->slug, 'minutes' => 5]))
        ->json();

    $this->travel(3)->seconds();
    ingestAt($project, [liveRequest(404)], now());

    $next = $this->getJson(route('live.data', [
        'current_team' => $team->slug,
        'minutes' => 5,
        'since' => $first['to'],
        'after' => $first['events'][0]['id'],
    ]))->json();

    expect($next['from'])->toBe($first['to'] - 30)
        ->and(collect($next['seconds'])->pluck('t')->all())->toBe([now()->getTimestamp() - 23, now()->getTimestamp()])
        ->and($next['events'])->toHaveCount(1)
        ->and($next['events'][0])->toMatchArray(['status' => 404, 'tone' => 'warn']);
});

test('events keep the path and drop the query string, which may carry tokens', function () {
    [$user, $team, $project] = liveTeam();

    ingestAt($project, [liveRequest(url: 'https://shop.test/reset?token=secret')], now());

    $this->actingAs($user)
        ->getJson(route('live.data', ['current_team' => $team->slug]))
        ->assertJsonPath('events.0.detail', '/reset')
        ->assertDontSee('secret');
});

test('the live data shows only the team\'s own apps', function () {
    [$user, $team, $project] = liveTeam();
    $other = Project::factory()->create(['name' => 'Elsewhere']);

    ingestAt($project, [liveRequest()], now());
    ingestAt($other, [liveRequest()], now());

    $response = $this->actingAs($user)
        ->getJson(route('live.data', ['current_team' => $team->slug]))
        ->assertOk();

    expect(collect($response->json('seconds'))->pluck('p')->unique()->all())->toBe([$project->id])
        ->and(collect($response->json('events'))->pluck('p')->unique()->all())->toBe([$project->id]);

    $this->actingAs(User::factory()->create())
        ->getJson(route('live.data', ['current_team' => $team->slug]))
        ->assertForbidden();
});

test('a window the page does not offer is refused', function () {
    [$user, $team] = liveTeam();

    $this->actingAs($user)
        ->getJson(route('live.data', ['current_team' => $team->slug, 'minutes' => 7]))
        ->assertUnprocessable();
});

test('the servers\' newest samples and last hour of CPU come along when asked for', function () {
    [$user, $team] = liveTeam();
    $server = Server::factory()->create(['team_id' => $team->id, 'name' => 'web-1']);
    ServerMetric::factory()->for($server)->minutesAgo(90)->create(['cpu_percent' => 99]);
    ServerMetric::factory()->for($server)->minutesAgo(2)->create(['cpu_percent' => 20]);
    ServerMetric::factory()->for($server)->minutesAgo(1)->create(['cpu_percent' => 37.25]);

    $this->actingAs($user)
        ->getJson(route('live.data', ['current_team' => $team->slug]))
        ->assertJsonPath('servers', null);

    $this->getJson(route('live.data', ['current_team' => $team->slug, 'servers' => 1]))
        ->assertJsonPath('servers.0.name', 'web-1')
        ->assertJsonPath('servers.0.latest.cpu', 37.3)
        ->assertJsonPath('servers.0.cpu_hour', [
            ['t' => now()->startOfMinute()->subMinutes(2)->getTimestamp(), 'cpu' => 20, 'cpu_max' => 20],
            ['t' => now()->startOfMinute()->subMinute()->getTimestamp(), 'cpu' => 37.3, 'cpu_max' => 37.3],
        ]);
});

test('the live page lists the team\'s apps and servers', function () {
    [$user, $team, $project] = liveTeam();
    Server::factory()->create(['team_id' => $team->id, 'name' => 'web-1']);

    $this->actingAs($user)
        ->get(route('live', ['current_team' => $team->slug]))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('live/index', false)
            ->where('apps.0.name', 'Shop')
            ->where('apps.0.server_id', null)
            ->where('servers.0.name', 'web-1')
            ->where('windows', [5, 15, 30, 60])
        );
});

test('a broken live store never fails an ingest', function () {
    [, , $project] = liveTeam();

    app()->instance(LiveStore::class, new class implements LiveStore
    {
        public function increment(array $counters, int $ttl): void
        {
            throw new RuntimeException('Redis went away');
        }

        public function counters(array $keys): array
        {
            return [];
        }

        public function nextIds(string $sequence, int $count, int $ttl): int
        {
            return 0;
        }

        public function prepend(string $list, array $entries, int $keep, int $ttl): void {}

        public function newest(string $list, int $count): array
        {
            return [];
        }
    });

    ingestAt($project, [liveRequest()], now());

    expect(Record::query()->where('project_id', $project->id)->count())->toBe(1);
});
