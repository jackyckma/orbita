/** Enter sends a chat line. IME confirmation (composition / keyCode 229) does not. */
export function shouldSendOnEnter(event, imeComposing) {
  if (!event || event.key !== "Enter" || event.shiftKey) return false;
  if (event.isComposing || imeComposing || event.keyCode === 229) return false;
  return true;
}
