<?php

use App\Models\Project;
use App\Models\Server;
use App\Models\ServerMetric;
use App\Models\User;
use App\Services\IngestService;

function liveBrowserRequest(string $url, int $status = 200): array
{
    return [
        't' => 'request',
        'method' => 'GET',
        'url' => $url,
        'route_path' => parse_url($url, PHP_URL_PATH),
        'status_code' => $status,
        'duration' => 25_000,
        'headers' => json_encode(['user-agent' => ['Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0']]),
    ];
}

it('shows what the apps do as it happens, without a reload', function () {
    $user = User::factory()->create();
    $team = $user->currentTeam;
    $shop = Project::factory()->create(['team_id' => $team->id, 'name' => 'Shop']);
    Project::factory()->create(['team_id' => $team->id, 'name' => 'Docs']);

    app(IngestService::class)->ingest($shop, [liveBrowserRequest('https://shop.test/cart')]);

    $this->actingAs($user);

    $page = visit("/{$team->slug}/live")
        ->assertSee('Live')
        ->assertSee('/cart')
        ->assertSee('Quiet in this window: Docs')
        ->assertDontSee('Custom');

    app(IngestService::class)->ingest($shop, [
        liveBrowserRequest('https://shop.test/checkout', 503),
        ['t' => 'exception', 'class' => 'RuntimeException', 'message' => 'Payment gateway timed out'],
    ]);

    $page->wait(2.5)
        ->assertSee('/checkout')
        ->assertSee('Payment gateway timed out')
        ->click('[aria-label="Event filter"] button:nth-child(3)')
        ->assertDontSee('/cart')
        ->assertSee('/checkout')
        ->assertNoJavaScriptErrors();
});

it('shows each server with its last hour, its usage and its apps, and follows one', function () {
    $user = User::factory()->create();
    $team = $user->currentTeam;
    $web = Server::factory()->create(['team_id' => $team->id, 'name' => 'web-1', 'cpu_count' => 2, 'last_seen_at' => now()]);
    $db = Server::factory()->create(['team_id' => $team->id, 'name' => 'db-1', 'cpu_count' => 1, 'last_seen_at' => now()->subHour()]);
    $shop = Project::factory()->create(['team_id' => $team->id, 'name' => 'Shop', 'server_id' => $web->id]);
    $docs = Project::factory()->create(['team_id' => $team->id, 'name' => 'Docs', 'server_id' => $db->id]);

    foreach (range(59, 1) as $minutes) {
        ServerMetric::factory()->for($web)->minutesAgo($minutes)->create([
            'cpu_percent' => 20 + 15 * sin($minutes / 6) + ($minutes % 7),
            'load_1' => 0.8,
            'disk_used' => 46 * 1024 ** 3,
        ]);
    }

    app(IngestService::class)->ingest($shop, [liveBrowserRequest('https://shop.test/cart')]);
    app(IngestService::class)->ingest($docs, [liveBrowserRequest('https://docs.test/guide')]);

    $this->actingAs($user);

    visit("/{$team->slug}/live")
        ->assertSee('1/2 online')
        ->assertSee('web-1')
        ->assertSee('2 vCPU')
        ->assertSee('92%')
        ->assertSee('Offline · last seen')
        ->assertSee('/guide')
        ->screenshotElement('[data-server="web-1"]', 'live-server-card')
        ->click('[data-server="web-1"] button[aria-pressed]')
        ->assertSee('The apps on web-1')
        ->assertSee('Following')
        ->assertSee('/cart')
        ->assertDontSee('/guide')
        ->assertNoJavaScriptErrors();
});
