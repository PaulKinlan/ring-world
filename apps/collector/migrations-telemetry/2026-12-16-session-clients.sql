-- Resolve the first boot marker even outside a digest's time window. No new
-- retention surface: the metadata expires with the underlying events.
CREATE INDEX events_boot ON events(session, t, id) WHERE name = 'obs.start';
CREATE VIEW session_clients AS
SELECT session,
  CASE json_extract(data_json, '$.automated') WHEN 1 THEN 'agent' WHEN 0 THEN 'human' END AS automation,
  json_extract(data_json, '$.webdriver') AS webdriver,
  json_extract(data_json, '$.browser') AS browser,
  json_extract(data_json, '$.platform') AS platform,
  json_extract(data_json, '$.hardwareConcurrency') AS hardwareConcurrency
FROM events AS boot
WHERE name = 'obs.start' AND json_valid(data_json) AND id = (
  SELECT id FROM events WHERE session = boot.session AND name = 'obs.start' ORDER BY t, id LIMIT 1
);
