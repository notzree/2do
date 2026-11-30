import { and, eq, getTableColumns, lte, min, ne, or, sql } from "drizzle-orm";
import type { PlannerStore } from "./planner.ts";
import { extractionJobs as jobs } from "./schema.ts";

export type ExtractionJob = typeof jobs.$inferSelect;
export type ExtractionClaim = Omit<ExtractionJob, "input"> & { input: string };
type ExtractionLease = Pick<ExtractionJob, "taskId" | "typeId" | "revision" | "epoch" | "attempts">;
const lease = (job: ExtractionLease) =>
  and(
    eq(jobs.taskId, job.taskId),
    eq(jobs.typeId, job.typeId),
    eq(jobs.revision, job.revision),
    eq(jobs.epoch, job.epoch),
    eq(jobs.attempts, job.attempts),
  );

export class ExtractionQueue {
  constructor(private readonly db: PlannerStore) {}
  enqueue(job: ExtractionJob) {
    this.db
      .insert(jobs)
      .values(job)
      .onConflictDoUpdate({
        target: [jobs.taskId, jobs.typeId],
        set: job,
        setWhere: or(ne(jobs.revision, job.revision), ne(jobs.epoch, job.epoch)),
      })
      .run();
  }
  cancelTask(id: string) {
    this.db.delete(jobs).where(eq(jobs.taskId, id)).run();
  }
  nextDue() {
    return this.db
      .select({ due: min(jobs.due) })
      .from(jobs)
      .get()!.due;
  }
  claimDue(now: number, leaseMs: number, limit: number) {
    const ready = this.db
      // Decode each payload after its lease commits; a malformed row must consume
      // only its own retry budget. Selecting the raw text uses the same index/read.
      .select({ ...getTableColumns(jobs), input: sql<string>`${jobs.input}` })
      .from(jobs)
      .where(lte(jobs.due, now))
      .orderBy(jobs.due, jobs.taskId, jobs.typeId)
      .limit(limit)
      .all();
    return ready.map((job) => {
      const claimed = { attempts: job.attempts + 1, due: now + leaseMs };
      this.db.update(jobs).set(claimed).where(lease(job)).run();
      return { ...job, ...claimed };
    });
  }
  finish(job: ExtractionLease) {
    return this.db.delete(jobs).where(lease(job)).returning({ id: jobs.taskId }).get();
  }
  retry(job: ExtractionLease) {
    this.db
      .update(jobs)
      .set({ due: Date.now() + 2000 * job.attempts })
      .where(lease(job))
      .run();
  }
}
