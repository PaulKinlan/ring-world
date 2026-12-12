import { mountSidekickWhistle } from './controls.ts';
import { type CommandSession, createSidekickCommands } from './dispatch.ts';

/** Install for an active private session only; #4881 owns world and flag selection. */
export function mountSidekickCommands(
  options: CommandSession & { root: HTMLElement; flags: readonly string[] },
) {
  if (!options.flags.includes('sidekick')) return null;
  const commands = createSidekickCommands(options);
  const dispose = mountSidekickWhistle(options.root, commands.recall);
  return { ...commands, dispose };
}
