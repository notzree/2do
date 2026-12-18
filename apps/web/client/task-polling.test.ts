import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";
import { taskPollInterval } from "./task-polling.ts";

it("backs off unchanged pending data, resets on progress, and stops on terminal data", () => {
  const client = new QueryClient();
  const key = ["summaries"];
  const cache = (rows: { classification: string; extracting?: boolean }[]) =>
    client.setQueryData<typeof rows>(key, rows);
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
  try {
    const first = cache([{ classification: "pending" }]);
    expect(taskPollInterval(first, true, false)).toBe(1500);
    clock.mockReturnValue(8_000);
    const same = cache([{ classification: "pending" }]);
    expect(same).toBe(first);
    expect(taskPollInterval(same, true, false)).toBe(5000);
    clock.mockReturnValue(35_000);
    expect(taskPollInterval(same, true, false)).toBe(15000);
    expect(taskPollInterval(same, true, true)).toBe(30000);
    const changed = cache([{ classification: "idle", extracting: true }]);
    expect(taskPollInterval(changed, true, false)).toBe(1500);
    expect(taskPollInterval(cache([{ classification: "failed" }]), false, false)).toBe(false);
    expect(taskPollInterval(undefined, undefined, true)).toBe(false);
  } finally {
    clock.mockRestore();
    client.clear();
  }
});

it("pauses only deferred capture polling while preserving active workflow updates", async () => {
  const { capturePollInterval } = await import("./task-polling.ts");
  const time = vi.spyOn(Date, "now").mockReturnValue(1_000);
  try {
    const row = { classification: "pending", classificationResumeAt: 31_000 };
    expect(capturePollInterval([row],false)).toBe(32_000);
    expect(capturePollInterval(row,false,true)).toBe(1500);
    expect(capturePollInterval([row,{classification:"pending"}],false)).toBe(1500);
    time.mockReturnValue(35_000);
    expect(capturePollInterval(row,true)).toBe(30_000);
    expect(capturePollInterval(row,false)).toBe(5_000);
    expect(capturePollInterval([{classification:"idle"}],false)).toBe(false);
  } finally { time.mockRestore(); }
});
