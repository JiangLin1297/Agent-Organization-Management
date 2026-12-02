export function canReportTo(
  lines: ReadonlyMap<string, string | null | undefined>, member: string | undefined, supervisor: string,
) {
  const visited = new Set([member]);
  let current: string | null | undefined = supervisor;
  while (current) {
    if (visited.has(current) || !lines.has(current)) return false;
    visited.add(current);
    current = lines.get(current);
  }
  return true;
}
