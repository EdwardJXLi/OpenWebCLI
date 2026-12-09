export type FocusPane = 'composer' | 'sidebar' | 'chat';

export type CtrlCAction =
  | 'close_modal'
  | 'cancel_generation'
  | 'focus_composer'
  | 'clear_composer'
  | 'clear_attachments'
  | 'arm_exit'
  | 'exit';

export interface CtrlCState {
  hasModal: boolean;
  isStreaming?: boolean;
  focus: FocusPane;
  composerValue: string;
  hasDraftAttachments?: boolean;
  ctrlCPending: boolean;
}

export function resolveCtrlCAction(state: CtrlCState): CtrlCAction {
  if (state.hasModal) {
    return 'close_modal';
  }
  if (state.isStreaming) {
    return 'cancel_generation';
  }
  if (state.focus !== 'composer') {
    return 'focus_composer';
  }
  if (state.composerValue.length > 0) {
    return 'clear_composer';
  }
  if (state.hasDraftAttachments) {
    return 'clear_attachments';
  }
  if (state.ctrlCPending) {
    return 'exit';
  }
  return 'arm_exit';
}

export const SLASH_COMMANDS = [
  '/help',
  '/new',
  '/open',
  '/temp',
  '/model',
  '/system',
  '/params',
  '/reasoning',
  '/attach',
  '/paste',
  '/knowledge',
  '/prompt',
  '/memories',
  '/tools',
  '/features',
  '/mcp',
  '/tags',
  '/folder',
  '/auth',
  '/logout',
  '/clear-attachments',
  '/export',
  '/quit',
];

export interface SlashCompletionState {
  seed: string;
  matches: string[];
  index: number;
}

export function isTypingSlashCommand(value: string): boolean {
  return value.startsWith('/') && !value.includes(' ');
}

export function getMatchingSlashCommands(value: string, limit = 6): string[] {
  if (!isTypingSlashCommand(value)) {
    return [];
  }
  const matches = SLASH_COMMANDS.filter((c) => c.startsWith(value));
  return limit > 0 ? matches.slice(0, limit) : matches;
}

export function resolveSlashTabCompletion(
  value: string,
  current: SlashCompletionState | null,
  reverse = false,
): { nextValue: string; nextState: SlashCompletionState | null } | null {
  if (!isTypingSlashCommand(value)) {
    return null;
  }

  if (
    current &&
    current.matches.length > 0 &&
    current.matches[current.index] === value
  ) {
    const delta = reverse ? -1 : 1;
    const nextIndex =
      (current.index + delta + current.matches.length) % current.matches.length;
    const nextValue = current.matches[nextIndex]!;
    return {
      nextValue,
      nextState: { ...current, index: nextIndex },
    };
  }

  const matches = getMatchingSlashCommands(value, 0);
  if (matches.length === 0) {
    return { nextValue: value, nextState: null };
  }

  const nextIndex = reverse ? matches.length - 1 : 0;
  const nextValue = matches[nextIndex]!;
  return {
    nextValue,
    nextState: {
      seed: value,
      matches,
      index: nextIndex,
    },
  };
}
