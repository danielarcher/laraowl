<?php

namespace App\Services\Live;

/**
 * The live window in memory, for tests. The data is static so it outlives
 * a container rebuilt between requests, as in browser tests; TestCase
 * clears it before each test. Expiry is not modelled.
 */
class ArrayLiveStore implements LiveStore
{
    /** @var array<string, array<string, int>> */
    private static array $hashes = [];

    /** @var array<string, list<string>> */
    private static array $lists = [];

    /** @var array<string, int> */
    private static array $sequences = [];

    public static function flush(): void
    {
        self::$hashes = [];
        self::$lists = [];
        self::$sequences = [];
    }

    public function increment(array $counters, int $ttl): void
    {
        foreach ($counters as $key => $fields) {
            foreach ($fields as $field => $amount) {
                self::$hashes[$key][(string) $field] = (self::$hashes[$key][(string) $field] ?? 0) + $amount;
            }
        }
    }

    public function counters(array $keys): array
    {
        return array_intersect_key(self::$hashes, array_flip($keys));
    }

    public function nextIds(string $sequence, int $count, int $ttl): int
    {
        return self::$sequences[$sequence] = (self::$sequences[$sequence] ?? 0) + $count;
    }

    public function prepend(string $list, array $entries, int $keep, int $ttl): void
    {
        self::$lists[$list] = array_slice([...array_reverse($entries), ...(self::$lists[$list] ?? [])], 0, $keep);
    }

    public function newest(string $list, int $count): array
    {
        return array_slice(self::$lists[$list] ?? [], 0, $count);
    }
}
