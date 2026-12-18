<?php

use App\Enums\TeamRole;
use App\Models\Server;
use App\Models\ServerMetric;
use App\Models\Team;
use App\Models\User;

it('switches a server chart to the last 3 and 6 hours', function () {
    $team = Team::factory()->create();
    $user = User::factory()->create();
    $team->members()->attach($user, ['role' => TeamRole::Owner->value]);
    $server = Server::factory()->create(['team_id' => $team->id, 'name' => 'web-1']);

    foreach ([1, 120, 300] as $minutes) {
        ServerMetric::factory()->for($server)->minutesAgo($minutes)->create();
    }

    $this->actingAs($user);

    visit("/{$team->slug}/servers/{$server->id}?period=24h")
        ->assertSee('web-1')
        ->click('3H')
        ->assertQueryStringHas('period', '3h')
        ->assertAttribute('a[aria-current="true"]', 'href', "/{$team->slug}/servers/{$server->id}?period=3h")
        ->click('6H')
        ->assertQueryStringHas('period', '6h')
        ->assertAttribute('a[aria-current="true"]', 'href', "/{$team->slug}/servers/{$server->id}?period=6h")
        ->assertNoJavaScriptErrors();
});
