-- Restrict per-session probes to marker events, not every frame or span.
CREATE INDEX events_client_markers ON events(session, t, id)
WHERE name IN ('obs.start', 'gpu', 'perf.device', 'render.adapter');

-- Shared by players=1 (bounded by received_at) and session_clients (all retained markers).
CREATE VIEW automated_markers AS
SELECT id, session, t, received_at FROM events
WHERE name IN ('obs.start', 'gpu', 'perf.device', 'render.adapter')
  AND CASE WHEN json_valid(data_json) THEN
    (name = 'obs.start' AND json_extract(data_json, '$.automated') = 1)
    OR (name IN ('gpu', 'perf.device') AND json_extract(data_json, '$.isSoftware') = 1)
    OR (name = 'perf.device' AND lower(json_extract(data_json, '$.arch')) IN ('swiftshader', 'llvmpipe'))
    OR (name = 'render.adapter' AND json_extract(data_json, '$.isFallbackAdapter') = 1)
  END;

DROP VIEW session_clients;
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
  FROM events WHERE name IN ('obs.start', 'gpu', 'perf.device', 'render.adapter')
) AS client
-- Keep exactly one row and only take metadata from the first boot. A software
-- marker can still identify an agent if the boot never arrived or expired.
WHERE id = coalesce(
  (SELECT id FROM events WHERE session = client.session AND name = 'obs.start' ORDER BY t, id LIMIT 1),
  (SELECT id FROM automated_markers WHERE session = client.session ORDER BY t, id LIMIT 1)
);
