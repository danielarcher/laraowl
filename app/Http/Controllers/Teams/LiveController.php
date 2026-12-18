<?php

namespace App\Http\Controllers\Teams;

use App\Http\Controllers\Controller;
use App\Models\Project;
use App\Models\Team;
use App\Services\IngestQueue;
use App\Services\Live\LiveWindow;
use App\Services\RollupWriter;
use App\Services\ServerMetricService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use Inertia\Inertia;
use Inertia\Response;

class LiveController extends Controller
{
    public function __construct(
        private LiveWindow $live,
        private ServerMetricService $servers,
        private IngestQueue $ingest,
    ) {}

    /**
     * Every app of the team as it happens: the page, which then asks for
     * data every second.
     */
    public function index(Team $current_team): Response
    {
        return Inertia::render('live/index', [
            'apps' => $current_team->projects()
                ->orderBy('name')
                ->get(['id', 'name', 'slug', 'server_id'])
                ->map(fn (Project $project) => $project->only(['id', 'name', 'slug', 'server_id']))
                ->values(),
            'servers' => $this->servers->latest($current_team),
            'windows' => LiveWindow::WINDOWS,
            'latencyBoundaries' => RollupWriter::LATENCY_BOUNDARIES,
        ]);
    }

    /**
     * The live window, or what changed since the last ask: seconds from
     * `since` (with an overlap for late counts) and events after `after`.
     * Reads Redis only, apart from the team's app ids and, when asked for,
     * the servers' newest samples.
     */
    public function data(Request $request, Team $current_team): JsonResponse
    {
        $validated = $request->validate([
            'minutes' => ['nullable', 'integer', Rule::in(LiveWindow::WINDOWS)],
            'since' => ['nullable', 'integer', 'min:0'],
            'after' => ['nullable', 'integer', 'min:0'],
            'servers' => ['nullable', 'boolean'],
        ]);

        $window = $this->live->read(
            $current_team,
            $current_team->projects()->pluck('id')->all(),
            (int) ($validated['minutes'] ?? LiveWindow::WINDOWS[0]),
            isset($validated['since']) ? (int) $validated['since'] : null,
            isset($validated['after']) ? (int) $validated['after'] : null,
        );

        return response()->json([
            ...$window,
            'lag' => round($this->ingest->oldestWaitingSeconds() ?? 0.0, 1),
            'servers' => $request->boolean('servers') ? $this->servers->latest($current_team) : null,
        ])->header('Cache-Control', 'no-store');
    }
}
