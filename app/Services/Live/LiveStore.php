<?php

namespace App\Services\Live;

/**
 * Where the live page's last hour lives: per-second counters in hashes and
 * a short, capped list of recent events per team. Everything expires on its
 * own, so nothing here needs pruning.
 */
interface LiveStore
{
    /**
     * Adds each amount to its field, creating hashes as needed, and keeps
     * every touched hash for $ttl seconds.
     *
     * @param  array<string, array<string, int>>  $counters  hash key => field => amount
     */
    public function increment(array $counters, int $ttl): void;

    /**
     * The fields of each hash, keyed like the request; missing hashes are
     * left out.
     *
     * @param  list<string>  $keys
     * @return array<string, array<string, int>>
     */
    public function counters(array $keys): array;

    /**
     * Reserves $count consecutive ids from a sequence and returns the last.
     */
    public function nextIds(string $sequence, int $count, int $ttl): int;

    /**
     * Adds entries to the front of a list, the last one given ending up
     * first, and trims the list to its newest $keep.
     *
     * @param  list<string>  $entries
     */
    public function prepend(string $list, array $entries, int $keep, int $ttl): void;

    /**
     * The newest $count entries of a list, newest first.
     *
     * @return list<string>
     */
    public function newest(string $list, int $count): array;
}
