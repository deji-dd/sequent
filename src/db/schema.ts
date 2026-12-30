import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import type { ChaosConfig, EventType, NodeRuntimeState, WorkflowStatus } from '../core/types';

// Workflow Definitions Table
export const workflowDefinitionsTable = pgTable(
  'workflow_definitions',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    version: integer('version').default(1).notNull(),
    definition: jsonb('definition').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // listDefinitions() orders by updated_at DESC.
    index('idx_workflow_definitions_updated_at').on(t.updatedAt),
    check('workflow_definitions_version_check', sql`${t.version} > 0`),
  ]
);

// Workflow Executions Table
export const workflowExecutionsTable = pgTable(
  'workflow_executions',
  {
    id: text('id').primaryKey(),
    workflowDefinitionId: text('workflow_definition_id').notNull(),
    status: text('status').$type<WorkflowStatus>().notNull(),
    currentSequenceId: integer('current_sequence_id').default(0).notNull(),
    activeFencingToken: integer('active_fencing_token').default(0).notNull(),
    inputPayload: jsonb('input_payload').notNull(),
    outputPayload: jsonb('output_payload'),
    contextState: jsonb('context_state').default({}).notNull(),
    nodeStates: jsonb('node_states')
      .$type<Record<string, NodeRuntimeState>>()
      .default({})
      .notNull(),
    chaosConfig: jsonb('chaos_config').$type<ChaosConfig>(),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // listExecutions() default ordering, plus the two optional filters. Each index
    // ends with started_at so the ORDER BY ... DESC LIMIT query is an index scan.
    index('idx_workflow_executions_started_at').on(t.startedAt),
    index('idx_workflow_executions_status_started_at').on(t.status, t.startedAt),
    index('idx_workflow_executions_definition_started_at').on(t.workflowDefinitionId, t.startedAt),
    // Explicit retention sweeps delete terminal executions older than a cutoff.
    index('idx_workflow_executions_completed_at').on(t.completedAt),
    check(
      'workflow_executions_status_check',
      sql`${t.status} IN ('PENDING', 'RUNNING', 'FAILING', 'COMPENSATING', 'COMPLETED', 'FAILED', 'CANCELLED', 'POISON_PILL_BLOCKED')`
    ),
    check('workflow_executions_current_sequence_id_check', sql`${t.currentSequenceId} >= 0`),
    check('workflow_executions_active_fencing_token_check', sql`${t.activeFencingToken} >= 0`),
    check(
      'workflow_executions_completed_at_check',
      sql`${t.completedAt} IS NULL OR ${t.completedAt} >= ${t.startedAt}`
    ),
    foreignKey({
      columns: [t.workflowDefinitionId],
      foreignColumns: [workflowDefinitionsTable.id],
      name: 'workflow_executions_workflow_definition_id_fk',
    }).onDelete('restrict'),
  ]
);

// Append-only Event Log Table
export const eventLogTable = pgTable(
  'event_log',
  {
    id: text('id').primaryKey(),
    workflowExecutionId: text('workflow_execution_id').notNull(),
    sequenceId: integer('sequence_id').notNull(),
    nodeId: text('node_id'),
    eventType: text('event_type').$type<EventType>().notNull(),
    payload: jsonb('payload').notNull(),
    metadata: jsonb('metadata').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('idx_event_log_exec_seq_unique').on(t.workflowExecutionId, t.sequenceId),
    check('event_log_sequence_id_check', sql`${t.sequenceId} > 0`),
    foreignKey({
      columns: [t.workflowExecutionId],
      foreignColumns: [workflowExecutionsTable.id],
      name: 'event_log_workflow_execution_id_fk',
    }).onDelete('cascade'),
  ]
);

// Worker Leases & Fencing Tokens Table
export const workerLeasesTable = pgTable(
  'worker_leases',
  {
    id: text('id').primaryKey(), // `${executionId}:${nodeId}`
    workflowExecutionId: text('workflow_execution_id').notNull(),
    nodeId: text('node_id').notNull(),
    workerId: text('worker_id').notNull(),
    fencingToken: integer('fencing_token').notNull(),
    ttlMs: integer('ttl_ms').notNull(),
    status: text('status').default('active').notNull(),
    acquiredAt: timestamp('acquired_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // getActiveLeases(): status = 'active' AND expires_at > now().
    index('idx_worker_leases_status_expires').on(t.status, t.expiresAt),
    // One lease per (execution, node); also serves FK cascade lookups by execution.
    uniqueIndex('idx_worker_leases_exec_node_unique').on(t.workflowExecutionId, t.nodeId),
    check('worker_leases_status_check', sql`${t.status} IN ('active', 'expired', 'released')`),
    check('worker_leases_fencing_token_check', sql`${t.fencingToken} >= 0`),
    check('worker_leases_ttl_ms_check', sql`${t.ttlMs} > 0`),
    foreignKey({
      columns: [t.workflowExecutionId],
      foreignColumns: [workflowExecutionsTable.id],
      name: 'worker_leases_workflow_execution_id_fk',
    }).onDelete('cascade'),
  ]
);

// Poison Pill Quarantine Queue Table
export const poisonPillQueueTable = pgTable(
  'poison_pill_queue',
  {
    id: text('id').primaryKey(),
    workflowExecutionId: text('workflow_execution_id').notNull(),
    nodeId: text('node_id').notNull(),
    activityType: text('activity_type').notNull(),
    compensationType: text('compensation_type').notNull(),
    attempts: integer('attempts').notNull(),
    lastError: text('last_error').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status').default('PENDING').notNull(), // PENDING | RESOLVED | SKIPPED
    blockedAt: timestamp('blocked_at', { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => [
    // listPoisonPillItems() orders by blocked_at DESC.
    index('idx_poison_pill_blocked_at').on(t.blockedAt),
    // FK cascade / per-execution lookups.
    index('idx_poison_pill_execution').on(t.workflowExecutionId),
    uniqueIndex('idx_poison_pill_pending_unique')
      .on(t.workflowExecutionId, t.nodeId)
      .where(sql`${t.status} = 'PENDING'`),
    check('poison_pill_queue_status_check', sql`${t.status} IN ('PENDING', 'RESOLVED', 'SKIPPED')`),
    check('poison_pill_queue_attempts_check', sql`${t.attempts} >= 0`),
    check(
      'poison_pill_queue_resolution_check',
      sql`(${t.status} = 'PENDING' AND ${t.resolvedAt} IS NULL) OR (${t.status} <> 'PENDING' AND ${t.resolvedAt} IS NOT NULL)`
    ),
    foreignKey({
      columns: [t.workflowExecutionId],
      foreignColumns: [workflowExecutionsTable.id],
      name: 'poison_pill_queue_workflow_execution_id_fk',
    }).onDelete('cascade'),
  ]
);

export type WorkflowDefinitionRecord = typeof workflowDefinitionsTable.$inferSelect;
export type WorkflowExecutionRecord = typeof workflowExecutionsTable.$inferSelect;
export type EventLogRecord = typeof eventLogTable.$inferSelect;
export type WorkerLeaseRecord = typeof workerLeasesTable.$inferSelect;
export type PoisonPillRecord = typeof poisonPillQueueTable.$inferSelect;
