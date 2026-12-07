/**
 * Per-conversation serial execution.
 *
 * Every chat gets one FIFO line: a turn, a context snapshot or a session reset
 * observes the state left by the task before it. The queue owns the tail map so
 * no caller has to know how the chain is stitched or cleaned up.
 */

export class SerialQueue {
  private readonly tails = new Map<string, Promise<void>>()
  private stopped = false

  /** @param warn - receives the error text of a failed enqueued task. */
  constructor(private readonly warn: (message: string) => void) {}

  /** True while a task at this key is still running or waiting. */
  busy(key: string): boolean {
    return this.tails.has(key)
  }

  /** Run one task at this key's position; a failure is logged and never rethrown. */
  enqueue(key: string, execute: () => Promise<void>): void {
    const pending = (this.tails.get(key) ?? Promise.resolve())
      .then(async () => {
        if (!this.stopped) await execute()
      })
      .catch((error) => {
        // The key and the error travel with the line: the host logger keeps its
        // messages in a ring buffer no file sees, so the text here is the only
        // record of why a message produced no reply.
        this.warn(
          `onebot: message handling failed at ${key}: ${
            error instanceof Error ? (error.stack ?? error.message) : String(error)
          }`
        )
      })
      .finally(() => {
        if (this.tails.get(key) === pending) this.tails.delete(key)
      })
    this.tails.set(key, pending)
  }

  /** Run one task at this key's position and report its outcome to the caller. */
  serial<T>(key: string, execute: () => Promise<T>): Promise<T> {
    const task = (this.tails.get(key) ?? Promise.resolve()).then(() => {
      if (this.stopped) throw new Error("onebot: client is stopped")
      return execute()
    })
    const tail = task.then(
      () => undefined,
      () => undefined
    )
    this.tails.set(key, tail)
    void tail.finally(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key)
    })
    return task
  }

  /** Refuse new work; tasks already queued finish or are skipped per {@link enqueue}. */
  close(): void {
    this.stopped = true
  }

  /** Resolve once every queued task has settled. */
  idle(): Promise<unknown> {
    return Promise.allSettled(this.tails.values())
  }
}
