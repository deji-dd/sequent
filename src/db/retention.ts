/**
 * Explicit persistence retention.
 *
 * The orchestrator's EXECUTION_RETENTION_MS only evicts its in-memory working
 * set. Workflow history in PostgreSQL (executions, event log, leases, poison
 * pills) is retained until `WORKFLOW_HISTORY_RETENTION_DAYS` is set to a
 * positive number. Deleting an execution cascades to its children via the
 * foreign keys installed in Drizzle migration 0002.
 *
 * Unset/0 is an explicit "keep forever" policy, so enabling retention is always
 * an operator decision and never silently deletes history.
 */
import { workflowRepository } from './repository';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

let sweepTimer: ReturnType<typeof setInterval> | null = null;

export function getRetentionDays(): number {
  const days = Number(process.env.WORKFLOW_HISTORY_RETENTION_DAYS ?? 0);
  return Number.isFinite(days) && days > 0 ? days : 0;
}

/**
 * Deletes terminal executions whose completed_at is older than the configured
 * retention window. POISON_PILL_BLOCKED is deliberately not terminal for
 * retention because it still awaits an operator decision.
 */
export async function sweepExpiredHistory(now: Date = new Date()): Promise<number> {
  const days = getRetentionDays();
  if (days === 0) return 0;

  const cutoff = new Date(now.getTime() - days * DAY_MS);
  const deleted = await workflowRepository.deleteTerminalExecutionsBefore(cutoff);
  if (deleted > 0) {
    console.log(
      `[Sequent Retention] Deleted ${deleted} terminal execution(s) completed before ${cutoff.toISOString()}.`
    );
  }
  return deleted;
}

export function startRetentionSweeper(): void {
  if (getRetentionDays() === 0 || sweepTimer) return;
  const intervalMs = Math.max(
    60_000,
    Number(process.env.WORKFLOW_HISTORY_SWEEP_INTERVAL_MS || DEFAULT_SWEEP_INTERVAL_MS)
  );

  void sweepExpiredHistory().catch((err) => {
    console.error('[Sequent Retention] Sweep failed:', err);
  });

  sweepTimer = setInterval(() => {
    void sweepExpiredHistory().catch((err) => {
      console.error('[Sequent Retention] Sweep failed:', err);
    });
  }, intervalMs);
  // Do not keep the process alive solely for a maintenance sweep.
  (sweepTimer as any).unref?.();
}

export function stopRetentionSweeper(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
}
