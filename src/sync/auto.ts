// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Runs syncs one at a time and decides when kept-synced notes are due.

/** Runs jobs in order, so two syncs can never write to the same note or page at once. */
export class JobQueue {
  private tail: Promise<unknown> = Promise.resolve();
  add<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

export interface AutoSyncHost<Note> {
  notes(): Note[];
  isKept(note: Note): boolean;
  sync(note: Note): Promise<void>;
}

export class AutoSync<Note> {
  private readonly timers = new Map<Note, number>();
  private checking = false;
  private stopped = false;

  constructor(private readonly host: AutoSyncHost<Note>, private readonly quietMs = 5000) {}

  /** Called on every edit. The note syncs once typing has paused. */
  edited(note: Note): void {
    if (this.stopped || !this.host.isKept(note)) return;
    this.cancel(note);
    this.timers.set(note, window.setTimeout(() => {
      this.timers.delete(note);
      if (!this.stopped && this.host.isKept(note)) void this.host.sync(note);
    }, this.quietMs));
  }

  /** Checks every kept-synced note, skipping those being typed in. */
  async checkAll(): Promise<void> {
    if (this.checking || this.stopped) return;
    this.checking = true;
    try {
      for (const note of this.host.notes()) {
        if (this.stopped) return;
        if (!this.timers.has(note)) await this.host.sync(note);
      }
    } finally {
      this.checking = false;
    }
  }

  cancel(note: Note): void {
    const timer = this.timers.get(note);
    if (timer !== undefined) window.clearTimeout(timer);
    this.timers.delete(note);
  }

  stop(): void {
    this.stopped = true;
    for (const note of [...this.timers.keys()]) this.cancel(note);
  }
}
