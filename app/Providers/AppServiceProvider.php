<?php

namespace App\Providers;

use App\Services\ArrayIngestBuffer;
use App\Services\Domains\DomainProbe;
use App\Services\Domains\LiveDomainProbe;
use App\Services\IngestBuffer;
use App\Services\Live\ArrayLiveStore;
use App\Services\Live\LiveStore;
use App\Services\Live\RedisLiveStore;
use App\Services\Push\MinishlinkPushGateway;
use App\Services\Push\PushGateway;
use App\Services\RedisIngestBuffer;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\Date;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\ServiceProvider;
use Illuminate\Validation\Rules\Password;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        $this->app->singleton(IngestBuffer::class, fn ($app): IngestBuffer => match (config('laraowl.ingest.buffer')) {
            'array' => new ArrayIngestBuffer(config('laraowl.ingest.max_failed')),
            default => new RedisIngestBuffer(
                $app['redis']->connection(config('laraowl.ingest.redis_connection')),
                config('laraowl.ingest.max_failed'),
            ),
        });

        $this->app->singleton(LiveStore::class, fn ($app): LiveStore => match (config('laraowl.live.store')) {
            'array' => new ArrayLiveStore,
            default => new RedisLiveStore($app['redis']->connection(config('laraowl.live.redis_connection'))),
        });

        $this->app->bind(PushGateway::class, MinishlinkPushGateway::class);
        $this->app->bind(DomainProbe::class, LiveDomainProbe::class);
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        $this->configureDefaults();
    }

    /**
     * Configure default behaviors for production-ready applications.
     */
    protected function configureDefaults(): void
    {
        Date::use(CarbonImmutable::class);

        DB::prohibitDestructiveCommands(
            app()->isProduction(),
        );

        Password::defaults(fn (): ?Password => app()->isProduction()
            ? Password::min(12)
                ->mixedCase()
                ->letters()
                ->numbers()
                ->symbols()
                ->uncompromised()
            : null,
        );
    }
}
