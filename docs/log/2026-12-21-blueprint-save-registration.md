# Private blueprint save registration (#7238)

Fleet implementer. The panel discovers its local key by owner, so the literal scan alone
could not catch a missing registration. Registered `arcward.blueprints.v1` for
`apps/web/src/sidekick/library` as text-bearing device data and regenerated the privacy
table. The regression test failed with no matching owner before registration. All 23
save-registry Node tests then passed, including the exact location, world-export
exclusion and snapshot checks. No panel changes (#7198) or account sync here.
