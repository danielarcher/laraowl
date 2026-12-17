<?php

use App\Http\Controllers\Api\IngestController;
use App\Http\Controllers\Api\OtlpTraceController;
use App\Http\Controllers\Api\ServerMetricController;
use Illuminate\Support\Facades\Route;

Route::post('/ingest', IngestController::class)
    ->middleware('laraowl.token');

Route::post('/records', IngestController::class)
    ->middleware('laraowl.token');

// OpenTelemetry's OTLP/HTTP traces: OTEL_EXPORTER_OTLP_ENDPOINT=<laraowl>/api/otlp
Route::post('/otlp/v1/traces', OtlpTraceController::class)
    ->middleware('laraowl.token');

Route::post('/servers/metrics', ServerMetricController::class)
    ->middleware('laraowl.server-token');
