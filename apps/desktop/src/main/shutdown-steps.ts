/**
 * Runs the steps of the browser's shutdown one after another. A step that fails is logged under its
 * name and the remaining steps still run: one stuck download file must not cost the user the saved
 * session, and a failing history wipe must not leave the database open.
 * Returns the names of the steps that failed.
 */
export function runShutdownSteps(steps: readonly (readonly [name: string, run: () => void])[], log: (message: string, error: unknown) => void = (m, e) => console.error(m, e)): string[] {
  const failed: string[] = [];
  for (const [name, run] of steps) {
    try {
      run();
    } catch (error) {
      failed.push(name);
      log(`[shutdown] ${name} failed`, error);
    }
  }
  return failed;
}
