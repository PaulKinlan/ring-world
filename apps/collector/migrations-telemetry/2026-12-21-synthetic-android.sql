-- Android probes report server-scale CPU counts even with webdriver off (#7421).
-- Require a numeric count: SQLite also orders arbitrary text above integers.
DROP VIEW automated_markers;
CREATE VIEW automated_markers AS
SELECT id, session, t, received_at FROM events
WHERE name IN ('obs.start', 'gpu', 'perf.device', 'render.adapter')
  AND CASE WHEN json_valid(data_json) THEN
    (name = 'obs.start' AND (
      json_extract(data_json, '$.automated') = 1
      OR (json_extract(data_json, '$.platform') = 'Android'
          AND json_type(data_json, '$.hardwareConcurrency') IN ('integer', 'real')
          AND json_extract(data_json, '$.hardwareConcurrency') >= 64)
    ))
    OR (name IN ('gpu', 'perf.device') AND json_extract(data_json, '$.isSoftware') = 1)
    OR (name = 'perf.device' AND lower(json_extract(data_json, '$.arch')) IN ('swiftshader', 'llvmpipe'))
    OR (name = 'render.adapter' AND json_extract(data_json, '$.isFallbackAdapter') = 1)
  END;
