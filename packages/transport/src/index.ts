// @arcward/transport: Typed ports, request/response, the job pool, and shared-memory snapshots with a copy fallback.
// Public entry point. Other packages may import only from here.
export {
  Channel,
  type ChannelOptions,
  REPLY_TYPE,
  type RequestOptions,
  Transfer,
  withTransfer,
} from './channel.ts';
export {
  type JobOutput,
  JobPool,
  type JobPoolOptions,
  type JobPoolStats,
  type ServeJobsOptions,
  serveJobs,
} from './job-pool.ts';
export { CancelledError, listen, type PortLike, RemoteError, TimeoutError } from './port.ts';
export {
  createSnapshotBuffer,
  isShared,
  type SnapshotName,
  SnapshotReader,
  type SnapshotReaderOptions,
  SnapshotWriter,
  type SnapshotWriterOptions,
} from './snapshot.ts';
