<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\IngestQueue;
use App\Services\Otlp\TraceTranslator;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Opentelemetry\Proto\Collector\Trace\V1\ExportTraceServiceRequest;
use Opentelemetry\Proto\Collector\Trace\V1\ExportTraceServiceResponse;
use Throwable;

class OtlpTraceController extends Controller
{
    /**
     * OpenTelemetry's trace export over HTTP (OTLP, protobuf or JSON), for
     * apps that report through OpenTelemetry instead of laraowl/client. The
     * spans become LaraOwl records here and are buffered like any batch.
     */
    public function __invoke(Request $request, IngestQueue $queue, TraceTranslator $translator): Response
    {
        $json = str_contains((string) $request->header('Content-Type'), 'json');
        $body = $request->getContent();

        if (strtolower((string) $request->header('Content-Encoding')) === 'gzip') {
            $body = @gzdecode($body);
        }

        $export = new ExportTraceServiceRequest;

        try {
            if (! is_string($body)) {
                throw new \UnexpectedValueException('The body could not be decompressed.');
            }

            $json ? $export->mergeFromJsonString($body, true) : $export->mergeFromString($body);
        } catch (Throwable) {
            return response('Invalid OTLP trace export.', 400);
        }

        $records = $translator->translate($export);
        $batch = json_encode(['records' => $records], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);

        if ($records !== [] && ! $queue->accept($request->attributes->get('project_id'), $batch)) {
            return response('LaraOwl is catching up on a backlog; try again shortly.', 503, ['Retry-After' => '30']);
        }

        $reply = new ExportTraceServiceResponse;

        return $json
            ? response($reply->serializeToJsonString(), 200, ['Content-Type' => 'application/json'])
            : response($reply->serializeToString(), 200, ['Content-Type' => 'application/x-protobuf']);
    }
}
