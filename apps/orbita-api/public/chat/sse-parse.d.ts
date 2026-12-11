export function consumeSseBuffer(buffer: string): {
  events: Array<{ event: string; data: string }>;
  rest: string;
};
