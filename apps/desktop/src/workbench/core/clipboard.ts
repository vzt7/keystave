/** A missing clipboard and a rejected write both require a manual copy. */
export async function writeClipboardText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const COPY_FEEDBACK_MS = 1600;
