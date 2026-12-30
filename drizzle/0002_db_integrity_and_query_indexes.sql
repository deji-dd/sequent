-- Legitimate children of deleted executions are removed so the new foreign keys
-- can be installed. These rows are already unreachable (their execution id no
-- longer exists) and none of the production tables had an orphaned event_log.
DELETE FROM "event_log" e WHERE NOT EXISTS (SELECT 1 FROM "workflow_executions" x WHERE x."id" = e."workflow_execution_id");--> statement-breakpoint
DELETE FROM "worker_leases" l WHERE NOT EXISTS (SELECT 1 FROM "workflow_executions" x WHERE x."id" = l."workflow_execution_id");--> statement-breakpoint
DELETE FROM "poison_pill_queue" p WHERE NOT EXISTS (SELECT 1 FROM "workflow_executions" x WHERE x."id" = p."workflow_execution_id");--> statement-breakpoint
-- Legacy runtime DDL created a non-unique duplicate of the event sequence index
-- and a single-column status index that is superseded by the composite below.
DROP INDEX IF EXISTS "idx_event_log_exec_seq";--> statement-breakpoint
DROP INDEX IF EXISTS "idx_executions_status";--> statement-breakpoint
DROP INDEX IF EXISTS "idx_poison_pill_status";--> statement-breakpoint
DROP INDEX IF EXISTS "idx_worker_leases_expires";--> statement-breakpoint
ALTER TABLE "event_log" ADD CONSTRAINT "event_log_workflow_execution_id_fk" FOREIGN KEY ("workflow_execution_id") REFERENCES "public"."workflow_executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "poison_pill_queue" ADD CONSTRAINT "poison_pill_queue_workflow_execution_id_fk" FOREIGN KEY ("workflow_execution_id") REFERENCES "public"."workflow_executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_leases" ADD CONSTRAINT "worker_leases_workflow_execution_id_fk" FOREIGN KEY ("workflow_execution_id") REFERENCES "public"."workflow_executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_workflow_definition_id_fk" FOREIGN KEY ("workflow_definition_id") REFERENCES "public"."workflow_definitions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_poison_pill_blocked_at" ON "poison_pill_queue" USING btree ("blocked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_poison_pill_execution" ON "poison_pill_queue" USING btree ("workflow_execution_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_worker_leases_status_expires" ON "worker_leases" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_worker_leases_exec_node_unique" ON "worker_leases" USING btree ("workflow_execution_id","node_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_workflow_definitions_updated_at" ON "workflow_definitions" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_workflow_executions_started_at" ON "workflow_executions" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_workflow_executions_status_started_at" ON "workflow_executions" USING btree ("status","started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_workflow_executions_definition_started_at" ON "workflow_executions" USING btree ("workflow_definition_id","started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_workflow_executions_completed_at" ON "workflow_executions" USING btree ("completed_at");--> statement-breakpoint
ALTER TABLE "event_log" ADD CONSTRAINT "event_log_sequence_id_check" CHECK ("event_log"."sequence_id" > 0);--> statement-breakpoint
ALTER TABLE "poison_pill_queue" ADD CONSTRAINT "poison_pill_queue_status_check" CHECK ("poison_pill_queue"."status" IN ('PENDING', 'RESOLVED', 'SKIPPED'));--> statement-breakpoint
ALTER TABLE "poison_pill_queue" ADD CONSTRAINT "poison_pill_queue_attempts_check" CHECK ("poison_pill_queue"."attempts" >= 0);--> statement-breakpoint
ALTER TABLE "poison_pill_queue" ADD CONSTRAINT "poison_pill_queue_resolution_check" CHECK (("poison_pill_queue"."status" = 'PENDING' AND "poison_pill_queue"."resolved_at" IS NULL) OR ("poison_pill_queue"."status" <> 'PENDING' AND "poison_pill_queue"."resolved_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "worker_leases" ADD CONSTRAINT "worker_leases_status_check" CHECK ("worker_leases"."status" IN ('active', 'expired', 'released'));--> statement-breakpoint
ALTER TABLE "worker_leases" ADD CONSTRAINT "worker_leases_fencing_token_check" CHECK ("worker_leases"."fencing_token" >= 0);--> statement-breakpoint
ALTER TABLE "worker_leases" ADD CONSTRAINT "worker_leases_ttl_ms_check" CHECK ("worker_leases"."ttl_ms" > 0);--> statement-breakpoint
ALTER TABLE "workflow_definitions" ADD CONSTRAINT "workflow_definitions_version_check" CHECK ("workflow_definitions"."version" > 0);--> statement-breakpoint
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_status_check" CHECK ("workflow_executions"."status" IN ('PENDING', 'RUNNING', 'FAILING', 'COMPENSATING', 'COMPLETED', 'FAILED', 'CANCELLED', 'POISON_PILL_BLOCKED'));--> statement-breakpoint
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_current_sequence_id_check" CHECK ("workflow_executions"."current_sequence_id" >= 0);--> statement-breakpoint
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_active_fencing_token_check" CHECK ("workflow_executions"."active_fencing_token" >= 0);--> statement-breakpoint
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_completed_at_check" CHECK ("workflow_executions"."completed_at" IS NULL OR "workflow_executions"."completed_at" >= "workflow_executions"."started_at");
