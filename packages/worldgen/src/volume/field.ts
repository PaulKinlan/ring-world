// Continuous density/material sampling and padded block extraction for M2 sparse editable terrain
// volumes (docs/tasks/m2-digging-volume.md, docs/design/10-digging-and-building.md).
export { fillPaddedChunk } from './field-padded.ts';
export { baseDensityAt, sampleDensityAt, sampleVolumeInto } from './field-sample.ts';
