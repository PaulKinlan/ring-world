# 2026-12-07: digging and building (Claude, Fable 5.2)

- Paul decided D4: he wants digging and the ability to create structures.
- Added `docs/design/10-digging-and-building.md` (proposed approach: height field far, editable volume near, modular parts, undiggable ring foundation) and a decision record. Updated 03, 05 and 06.
- This reverses my earlier recommendation of height field only.
- Paul named Donkey Kong Bananza as the reference for destruction that stays fast. Checked: it is voxel based but smooth-meshed with per-voxel materials, not stacked cubes (gamesradar.com report of Nintendo interview; GDC 2026 talk). Added a reference section to 10.
- Paul decided digging goes all the way down to the ring structure. Added "How deep" to 10 with proposed depths (foundation is sculpted, so depth varies from zero to about 2 km).
