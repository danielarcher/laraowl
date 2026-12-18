<?php

use App\Models\Project;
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
