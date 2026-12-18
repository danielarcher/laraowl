<?php

namespace App\Services\Live;

use Illuminate\Redis\Connections\Connection;

/**
 * The live window in Redis: one pipeline per write and per read, so a
 * drained batch or a page poll costs a single round trip.
 */
class RedisLiveStore implements LiveStore
{
    public function __construct(private Connection $redis) {}

    public function increment(array $counters, int $ttl): void
    {
        if ($counters === []) {
            return;
        }

        $this->redis->pipeline(function ($pipe) use ($counters, $ttl) {
            foreach ($counters as $key => $fields) {
                foreach ($fields as $field => $amount) {
                    $pipe->hincrby($key, (string) $field, $amount);
                }

                $pipe->expire($key, $ttl);
            }
        });
    }

    public function counters(array $keys): array
    {
        if ($keys === []) {
            return [];
        }

        $replies = $this->redis->pipeline(function ($pipe) use ($keys) {
            foreach ($keys as $key) {
                $pipe->hgetall($key);
            }
        });

        $counters = [];

        foreach (array_values($keys) as $index => $key) {
            $fields = $replies[$index] ?? [];

            if (is_array($fields) && $fields !== []) {
                $counters[$key] = array_map('intval', $fields);
            }
        }

        return $counters;
    }

    public function nextIds(string $sequence, int $count, int $ttl): int
    {
        [$last] = $this->redis->pipeline(function ($pipe) use ($sequence, $count, $ttl) {
            $pipe->incrby($sequence, $count);
            $pipe->expire($sequence, $ttl);
        });

        return (int) $last;
    }

    public function prepend(string $list, array $entries, int $keep, int $ttl): void
    {
        if ($entries === []) {
            return;
        }

        $this->redis->pipeline(function ($pipe) use ($list, $entries, $keep, $ttl) {
            $pipe->lpush($list, ...$entries);
            $pipe->ltrim($list, 0, $keep - 1);
            $pipe->expire($list, $ttl);
        });
    }

    public function newest(string $list, int $count): array
    {
        $entries = $this->redis->lrange($list, 0, $count - 1);

        return is_array($entries) ? array_values(array_filter($entries, 'is_string')) : [];
    }
}
