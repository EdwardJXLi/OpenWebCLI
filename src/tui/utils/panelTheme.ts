import type { ComponentProps } from 'react';
import type { Box } from 'ink';

export type PanelBorderStyle = ComponentProps<typeof Box>['borderStyle'];

export const TEMPORARY_BORDER_STYLE: PanelBorderStyle = 'single';

export function getPanelBorderProps(
  focused: boolean,
  isTemporary = false,
): {
  borderStyle: PanelBorderStyle;
  borderColor: string;
  borderDimColor: boolean;
} {
  if (isTemporary) {
    return {
      borderStyle: TEMPORARY_BORDER_STYLE,
      borderColor: '#ff8800',
      borderDimColor: !focused,
    };
  }
  return {
    borderStyle: 'single',
    borderColor: focused ? 'cyan' : 'gray',
    borderDimColor: false,
  };
}
