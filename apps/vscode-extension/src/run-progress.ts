/**
 * How far a running transient has got (#525).
 *
 * `general-simulator --progress` appends a `"record": "progress"` line to the run's event stream
 * every 0.5 s of wall-clock time, and once when the run ends: the simulated time reached, the
 * `--tfinal` and the step. The stream is a file the solver writes while it runs, so following it
 * is a matter of reading what was appended since the last look. Nothing else here knows the
 * solver is running: a run that writes no progress (a `dc` run, an older engine) simply reports
 * none.
 */
import * as fs from "node:fs";

/** One progress record: the simulated time reached, out of `tFinal`. */
export interface ProgressPoint {
  time: number;
  tFinal: number;
}

/** The progress records in a run of complete JSONL lines. Every other record is skipped. */
export function parseProgressLines(text: string): ProgressPoint[] {
  const points: ProgressPoint[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    // Cheap first: the stream also carries events, summaries and L4 records, which are not
    // worth parsing here.
    if (line === "" || !line.includes('"progress"')) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const fields = record as Record<string, unknown>;
    if (fields.record !== "progress") continue;
    const time = fields.time;
    const tFinal = fields.t_final;
    if (typeof time === "number" && typeof tFinal === "number" && tFinal > 0) {
      points.push({ time, tFinal });
    }
  }
  return points;
}

/** The part of the file system the tail needs, so it can be tested without a solver. */
export interface TailIo {
  /** The bytes from `offset` to the end of `file`, or null when it does not exist yet. */
  readFrom(file: string, offset: number): Buffer | null;
}

export const nodeTailIo: TailIo = {
  readFrom(file, offset) {
    let fd: number;
    try {
      fd = fs.openSync(file, "r");
    } catch {
      return null;
    }
    try {
      const size = fs.fstatSync(fd).size;
      if (size <= offset) return Buffer.alloc(0);
      const buffer = Buffer.alloc(size - offset);
      fs.readSync(fd, buffer, 0, buffer.length, offset);
      return buffer;
    } finally {
      fs.closeSync(fd);
    }
  },
};

/**
 * Follow `file`'s progress records while a run is going.
 *
 * Reads what was appended every `intervalMs`, keeping a partial last line for the next read so a
 * record the solver is half-way through writing is not lost or misread. `stop()` reads once more
 * before stopping: the record the solver writes as it ends lands between the last tick and the
 * process exiting, and it is the one that says the run reached its end.
 */
export function tailProgress(
  file: string,
  onProgress: (point: ProgressPoint) => void,
  options: { intervalMs?: number; io?: TailIo } = {},
): { stop(): void } {
  const io = options.io ?? nodeTailIo;
  let offset = 0;
  let partial = "";
  const read = () => {
    const chunk = io.readFrom(file, offset);
    if (chunk === null || chunk.length === 0) return;
    offset += chunk.length;
    const text = partial + chunk.toString("utf8");
    const end = text.lastIndexOf("\n");
    partial = end < 0 ? text : text.slice(end + 1);
    if (end < 0) return;
    for (const point of parseProgressLines(text.slice(0, end))) onProgress(point);
  };
  const timer = setInterval(read, options.intervalMs ?? 500);
  return {
    stop() {
      clearInterval(timer);
      read();
    },
  };
}
