-- An option contract still held after its expiration is now worth nothing:
-- its expiry was never recorded. It used to keep its last quote. Stored
-- valuations keep the old values until their days are valued again, and a
-- rule change is not a changed fact. Mark each active account that held such
-- a contract from the day after its expiration, so the next portfolio update
-- rewrites them. A contract whose expiration only its OCC symbol gives is
-- marked from the first snapshot that holds it. Tomorrow's UTC date covers
-- a user whose day is ahead of UTC. A snapshot written before the relational
-- positions table keeps its positions in its JSON column only, which reads
-- still fall back to.
INSERT INTO projection_state (scope, dirty_from, version)
SELECT account_id, min(dirty_from), 1
FROM (
    SELECT held.account_id,
           coalesce(date(e.expiration, '+1 day'), held.snapshot_date) AS dirty_from
    FROM (
        SELECT s.account_id, s.snapshot_date, p.asset_id, p.quantity
        FROM snapshot_positions p
        JOIN holdings_snapshots s ON s.id = p.snapshot_id
        UNION ALL
        SELECT s.account_id, s.snapshot_date, j.key, json_extract(j.value, '$.quantity')
        FROM holdings_snapshots s, json_each(s.positions) j
        WHERE json_valid(s.positions)
          AND NOT EXISTS (SELECT 1 FROM snapshot_positions p WHERE p.snapshot_id = s.id)
    ) held
    JOIN (
        SELECT id,
               CASE WHEN json_valid(metadata)
                    THEN date(json_extract(metadata, '$.option.expiration'))
               END AS expiration
        FROM assets
        WHERE UPPER(TRIM(COALESCE(instrument_type, ''))) = 'OPTION'
    ) e ON e.id = held.asset_id
    WHERE CAST(held.quantity AS REAL) <> 0
      AND coalesce(e.expiration, '0000-01-01') < date('now', '+1 day')
      AND held.account_id IN (SELECT id FROM accounts WHERE is_archived = 0)
)
GROUP BY account_id
ON CONFLICT (scope) DO UPDATE SET
    dirty_from = min(coalesce(projection_state.dirty_from, excluded.dirty_from), excluded.dirty_from),
    version = projection_state.version + 1;
