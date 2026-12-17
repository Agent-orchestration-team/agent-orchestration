export type Attachment = { id: string; name: string; text: string };

export const attachmentTypes = ".txt,.md,.csv,.json";
const maxBytes = 2 * 1024 * 1024;

/** Reads plain-text files. The Runtime accepts text only, so other types are rejected up front. */
export async function readTextFiles(files: Iterable<File>) {
  const accepted: Attachment[] = [];
  const rejected: string[] = [];
  for (const file of files) {
    if (!/\.(txt|md|csv|json)$/i.test(file.name) || file.size > maxBytes) {
      rejected.push(file.name);
      continue;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      // The file may have been moved, deleted or locked after it was chosen.
      rejected.push(file.name);
      continue;
    }
    if (text.includes("\u0000")) rejected.push(file.name);
    else accepted.push({ id: crypto.randomUUID(), name: file.name, text });
  }
  return { accepted, rejected };
}

/** Attached text travels inside the plan request, after the person's own words. */
export function composeRequest(draft: string, attachments: Attachment[]) {
  const parts = [draft.trim()];
  for (const file of attachments) parts.push(`[첨부 자료: ${file.name}]\n${file.text.trim()}`);
  return parts.join("\n\n");
}
