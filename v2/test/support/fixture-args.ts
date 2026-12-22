// Ordinary writes no longer need sensitivity or consent annotations.
// Preserve supplied arguments so legacy compatibility cases can still pass
// explicit fields through the same fixture seam.
export function fixtureArgs<T extends Record<string, unknown>>(
  _tool: string,
  args: T,
): T {
  return args;
}
