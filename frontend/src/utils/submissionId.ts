let sequence = 0;

export function newSubmissionId(prefix: "chat" | "order") {
  const time = Date.now().toString(36);
  const nonce = Math.random().toString(36).slice(2).padEnd(10, "0");
  return `${prefix}_${time}_${(sequence += 1).toString(36)}_${nonce}`;
}
