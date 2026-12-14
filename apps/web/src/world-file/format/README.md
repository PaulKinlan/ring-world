# The .arcward world file

Writes everything in the save registry (`../../save-registry/`) to one compressed file and
reads it back (task `app-world-file-format`, #4913). The byte layout, limits and reader
rules are in `docs/design/48-keep-your-world.md`, section "File format".

```ts
import { exportWorld, importWorld, readWorldFile, WorldFileError } from './format/index.ts';

const stream = exportWorld({ build, onProgress });          // ReadableStream<Uint8Array>
const contents = await readWorldFile(file.stream());        // checks, writes nothing
const report = await importWorld(file.stream(), { mode: 'merge' });
// then reload the page: stores keep data in memory
```

Every refusal is a `WorldFileError` with a `code` and a message fit to show a player. Validation
failures change nothing. A write failure triggers rollback and verification. If a
`WorldRecoveryError` is thrown, keep the page open and call `await error.retry()`
after storage recovers. Only a true result confirms restoration. Backups live in memory.

Changing the layout: raise `WORLD_FILE_FORMAT_VERSION`, add an upgrader for the old version
to `WORLD_FILE_UPGRADERS`, and update the design section in the same pull request.
