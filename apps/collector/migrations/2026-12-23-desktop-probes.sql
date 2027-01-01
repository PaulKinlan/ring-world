-- Keep the partial index and both marker scans on the same event set.
DROP VIEW session_clients;
DROP VIEW automated_markers;
DROP INDEX events_client_markers;
CREATE INDEX events_client_markers ON events(session, t, id)
WHERE name IN ('obs.start', 'gpu', 'perf.device', 'render.adapter', 'navigation');

CREATE VIEW automated_markers AS
SELECT id, session, t, received_at FROM events
WHERE name IN ('obs.start', 'gpu', 'perf.device', 'render.adapter', 'navigation')
  AND CASE WHEN json_valid(data_json) THEN
    (name = 'obs.start' AND (
      json_extract(data_json, '$.automated') = 1
      OR (json_type(data_json, '$.hardwareConcurrency') IN ('integer', 'real') AND (
        (json_extract(data_json, '$.platform') = 'Android'
          AND json_extract(data_json, '$.hardwareConcurrency') >= 64)
        OR (coalesce(json_extract(data_json, '$.platform'), '') = ''
          AND json_extract(data_json, '$.hardwareConcurrency') >= 32)
      ))
    ))
    -- A cached document can load locally too. Require a nonzero transfer.
    OR (name = 'navigation'
      AND json_type(data_json, '$.ttfbMs') IN ('integer', 'real')
      AND json_extract(data_json, '$.ttfbMs') BETWEEN 0 AND 5
      AND json_type(data_json, '$.dclMs') IN ('integer', 'real')
      AND json_extract(data_json, '$.dclMs') BETWEEN 0 AND 80
      AND json_type(data_json, '$.bytes') IN ('integer', 'real')
      AND json_extract(data_json, '$.bytes') > 0
      AND json_extract(data_json, '$.bytes') < 5000)
    OR (name IN ('gpu', 'perf.device') AND json_extract(data_json, '$.isSoftware') = 1)
    OR (name = 'perf.device' AND lower(json_extract(data_json, '$.arch')) IN ('swiftshader', 'llvmpipe'))
    OR (name = 'render.adapter' AND json_extract(data_json, '$.isFallbackAdapter') = 1)
  END;

CREATE VIEW session_clients AS
SELECT session,
  CASE WHEN EXISTS (SELECT 1 FROM automated_markers WHERE session = client.session) THEN 'agent'
       WHEN json_extract(boot, '$.automated') = 0 THEN 'human' END AS automation,
  json_extract(boot, '$.webdriver') AS webdriver,
  json_extract(boot, '$.browser') AS browser,
  json_extract(boot, '$.platform') AS platform,
  json_extract(boot, '$.hardwareConcurrency') AS hardwareConcurrency
FROM (
  SELECT id, session, CASE WHEN name = 'obs.start' AND json_valid(data_json) THEN data_json END AS boot
  FROM events WHERE name IN ('obs.start', 'gpu', 'perf.device', 'render.adapter', 'navigation')
) AS client
-- Preserve first-boot metadata even when another event identifies the agent.
WHERE id = coalesce(
  (SELECT id FROM events WHERE session = client.session AND name = 'obs.start' ORDER BY t, id LIMIT 1),
  (SELECT id FROM automated_markers WHERE session = client.session ORDER BY t, id LIMIT 1)
);
