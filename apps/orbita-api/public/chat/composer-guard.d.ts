export function shouldSendOnEnter(
  event: {
    key?: string;
    shiftKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
  },
  imeComposing: boolean,
): boolean;
