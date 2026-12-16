import type { Firestore } from 'firebase-admin/firestore';
import type { UserDoc } from '../store/types.js';
import type { GarminDoc } from './types.js';

export interface GarminStore {
  getConnection(uid: string): Promise<GarminDoc | null>;
  startImport(uid: string, generation: number, now: number): Promise<{ connVersion: number } | null>;
  recordBatchProgress(
    uid: string,
    connVersion: number,
    generation: number,
    addedWorkouts: number,
    addedDays: number,
    minDay: string | null,
    maxDay: string | null,
    now: number,
  ): Promise<boolean>;
  finishImport(
    uid: string,
    connVersion: number,
    generation: number,
    skippedFiles: number,
    now: number,
  ): Promise<{ doc: GarminDoc; workoutsWritten: number; daysWritten: number } | null>;
  beginDisconnect(uid: string, now: number): Promise<{ purgeVersion: number } | null>;
  finishDisconnect(uid: string, expectedVersion: number): Promise<void>;
  deleteConnectionDoc(uid: string): Promise<void>;
}

const minDate = (a: string | null, b: string | null) => (!a ? b : !b ? a : a <= b ? a : b);
const maxDate = (a: string | null, b: string | null) => (!a ? b : !b ? a : a >= b ? a : b);

export class FirestoreGarminStore implements GarminStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('garmin'); }

  async getConnection(uid: string): Promise<GarminDoc | null> {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as GarminDoc) : null;
  }

  async startImport(uid: string, generation: number, now: number): Promise<{ connVersion: number } | null> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, prevSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const user = userSnap.data() as UserDoc | undefined;
      if (!user || user.deleting || user.generation !== generation) return null;
      const prev = prevSnap.data() as GarminDoc | undefined;
      const connVersion = (prev?.connVersion ?? 0) + 1;
      const next: GarminDoc = {
        provider: 'garmin',
        connVersion,
        status: 'importing',
        generation,
        workouts: prev?.workouts ?? 0,
        days: prev?.days ?? 0,
        skippedFiles: prev?.skippedFiles ?? 0,
        importedWorkoutsInRun: 0,
        importedDaysInRun: 0,
        runMinDay: null,
        runMaxDay: null,
        lastSyncAt: prev?.lastSyncAt ?? null,
        earliestDay: prev?.earliestDay ?? null,
        latestDay: prev?.latestDay ?? null,
        updatedAt: now,
      };
      tx.set(this.connRef(uid), next);
      return { connVersion };
    });
  }

  async recordBatchProgress(
    uid: string,
    connVersion: number,
    generation: number,
    addedWorkouts: number,
    addedDays: number,
    minDay: string | null,
    maxDay: string | null,
    now: number,
  ): Promise<boolean> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const user = userSnap.data() as UserDoc | undefined;
      if (!user || user.deleting || user.generation !== generation) return false;
      const doc = connSnap.data() as GarminDoc | undefined;
      if (!doc || doc.connVersion !== connVersion || doc.status !== 'importing') return false;
      tx.update(this.connRef(uid), {
        importedWorkoutsInRun: doc.importedWorkoutsInRun + addedWorkouts,
        importedDaysInRun: doc.importedDaysInRun + addedDays,
        runMinDay: minDate(doc.runMinDay, minDay),
        runMaxDay: maxDate(doc.runMaxDay, maxDay),
        updatedAt: now,
      });
      return true;
    });
  }

  async finishImport(
    uid: string,
    connVersion: number,
    generation: number,
    skippedFiles: number,
    now: number,
  ): Promise<{ doc: GarminDoc; workoutsWritten: number; daysWritten: number } | null> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const user = userSnap.data() as UserDoc | undefined;
      if (!user || user.deleting || user.generation !== generation) return null;
      const prev = connSnap.data() as GarminDoc | undefined;
      if (!prev || prev.connVersion !== connVersion || prev.status !== 'importing') return null;

      const next: GarminDoc = {
        ...prev,
        status: 'ready',
        workouts: prev.importedWorkoutsInRun,
        days: prev.importedDaysInRun,
        skippedFiles,
        lastSyncAt: now,
        earliestDay: prev.runMinDay,
        latestDay: prev.runMaxDay,
        updatedAt: now,
      };
      tx.set(this.connRef(uid), next);
      return { doc: next, workoutsWritten: prev.importedWorkoutsInRun, daysWritten: prev.importedDaysInRun };
    });
  }

  async beginDisconnect(uid: string, now: number): Promise<{ purgeVersion: number } | null> {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const doc = snap.data() as GarminDoc | undefined;
      if (!doc) return null;
      const nextVersion = doc.connVersion + 1;
      tx.update(this.connRef(uid), {
        connVersion: nextVersion,
        status: 'disconnecting',
        updatedAt: now,
      });
      return { purgeVersion: nextVersion };
    });
  }

  async finishDisconnect(uid: string, expectedVersion: number): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const doc = snap.data() as GarminDoc | undefined;
      if (!doc || doc.connVersion !== expectedVersion || doc.status !== 'disconnecting') return;
      tx.delete(this.connRef(uid));
    });
  }

  async deleteConnectionDoc(uid: string): Promise<void> {
    await this.connRef(uid).delete().catch(() => undefined);
  }
}
