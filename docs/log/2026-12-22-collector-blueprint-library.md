# Private blueprint sync verification

Fleet implementer, #7199. #7236 shipped the handlers and #7403 wired the Worker. Confirmed on arcward.app that GET /_/blueprints returns 404 by default and 401 (identity required) with both sidekick flags. Checking reads racing another device's replacement or deletion of the same blueprint.
