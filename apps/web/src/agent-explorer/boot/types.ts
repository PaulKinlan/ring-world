import type { AgentExplorerEngine } from '../engine.ts';
import type { AgentWorldSignalsState } from '../signals.ts';
import type {
  AgentExplorerGoal,
  AgentExplorerPersonaId,
  AgentExplorerPresetId,
  AgentExplorerSnapshot,
} from '../types.ts';

export const EXPLORER_AVATARS_EVENT = 'arcward:explorer-avatars';
export const AGENT_EXPLORER_STATUS_EVENT = 'arcward:agent-explorer-status';
export const AGENT_EXPLORER_TICK_MS = 100;
export const MAX_AGENT_TICK_MS = 3_600_000;

export const GOALS: readonly AgentExplorerGoal[] = [
  'landmark',
  'follow',
  'high_peak',
  'orbit_horizon',
  'scenic_circuit',
];

export const MANUAL_MOVE_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

export interface AgentExplorerController {
  readonly open: boolean;
  readonly rideAlongId: string | null;
  readonly count: number;
  readonly isSharedWorld: boolean;
  readonly activePersonaId: AgentExplorerPersonaId;
  setOpen(next: boolean): void;
  spawn(presetId: AgentExplorerPresetId): AgentExplorerSnapshot | null;
  dismiss(id: string): boolean;
  select(id: string | null): void;
  setGoal(id: string, goal: AgentExplorerGoal): boolean;
  startScenicCircuit(): AgentExplorerSnapshot | null;
  setPersona(id: string | null, personaId: AgentExplorerPersonaId): boolean;
  setPaused(id: string, paused: boolean): boolean;
  jumpToAgent(id: string): boolean;
  setRideAlong(id: string | null): boolean;
  getMcpMissionPrompt(): string;
  copyMcpMissionPrompt(): Promise<boolean>;
  getAgentLogText(): string;
  copyAgentLog(): Promise<boolean>;
  worldSignals(): AgentWorldSignalsState;
  step(dtS?: number): void;
  snapshots(): AgentExplorerSnapshot[];
  stop(): void;
}

export interface AttachAgentExplorerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly pathname?: string;
  readonly tickMs?: number;
  readonly autoStartLoop?: boolean;
  readonly initialOpen?: boolean;
  readonly engine?: AgentExplorerEngine;
  readonly copyText?: (text: string) => Promise<void> | void;
}

export interface ExplorerHudRefs {
  root: HTMLDivElement | null;
  pillBtn: HTMLButtonElement | null;
  pillLabel: HTMLSpanElement | null;
  drawer: HTMLElement | null;
  rosterRow: HTMLDivElement | null;
  lensCanvas: HTMLCanvasElement | null;
  statName: HTMLDivElement | null;
  statBearing: HTMLDivElement | null;
  statIntent: HTMLDivElement | null;
  statBadge: HTMLSpanElement | null;
  metricBiome: HTMLSpanElement | null;
  metricAltitude: HTMLSpanElement | null;
  metricStrip: HTMLSpanElement | null;
  metricWaypoint: HTMLSpanElement | null;
  metricIntent: HTMLSpanElement | null;
  metricSignals: HTMLSpanElement | null;
  circuitBtn: HTMLButtonElement | null;
  circuitBar: HTMLDivElement | null;
  circuitStatusEl: HTMLSpanElement | null;
  copyStatusEl: HTMLSpanElement | null;
  logList: HTMLUListElement | null;
  pauseBtn: HTMLButtonElement | null;
  dismissBtn: HTMLButtonElement | null;
  jumpBtn: HTMLButtonElement | null;
  rideBtn: HTMLButtonElement | null;
  sharedNote: HTMLParagraphElement | null;
  readonly spawnBtns: Map<AgentExplorerPresetId, HTMLButtonElement>;
  readonly personaBtns: Map<AgentExplorerPersonaId, HTMLButtonElement>;
  readonly goalBtns: Map<AgentExplorerGoal, HTMLButtonElement>;
}
