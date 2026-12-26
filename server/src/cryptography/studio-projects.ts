import { randomUUID } from 'node:crypto';
import { MongoServerError, type Db } from 'mongodb';
import { CryptoError, missing } from './config.js';
import { parseArtifact, type SourceArtifact } from './manifest.js';
import { exact, invalid, record, textValue } from './validation.js';

export type DraftContent = { manifestText: string; files: SourceArtifact['files'] };
export type ProjectOrigin = { type: 'project' | 'version'; id: string };
type Project = DraftContent & { _id: string; ownerId: string; slot: number; revision: number; updatedAt: string; origin?: ProjectOrigin };
const collection = 'cryptography_studio_projects';
const conflict = () => new CryptoError(409, 'CRYPTO_PROJECT_CONFLICT', 'This draft changed in another session. Reopen it before saving again.');

export async function ensureStudioIndexes(db: Db) {
  await db.collection(collection).createIndex({ ownerId: 1, slot: 1 }, { unique: true });
}

export function draftContent(value: Record<string, unknown>): DraftContent {
  const { manifestText } = value;
  if (typeof manifestText !== 'string' || Buffer.byteLength(manifestText) > 8 * 1024 || Buffer.from(manifestText).toString() !== manifestText) {
    invalid('The manifest must be UTF-8 text up to 8 KiB.');
  }
  const { files } = parseArtifact({ files: value.files }, true);
  if (files.some(file => file.path.toLowerCase() === 'manifest.json')) invalid('Import the project manifest separately from package files.');
  return { manifestText, files };
}

export function projectRevision(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid('A valid draft revision is required.');
  return value;
}

export function projectOrigin(value: unknown): ProjectOrigin | undefined {
  if (value === undefined) return;
  const origin = record(value); exact(origin, ['type', 'id']);
  if (origin.type !== 'project' && origin.type !== 'version') invalid('Invalid research source.');
  return { type: origin.type, id: textValue(origin.id, 80) };
}

export function studioProjects(db: Db) {
  const projects = db.collection<Project>(collection);
  const expose = ({ _id, ownerId: _owner, slot: _slot, ...rest }: Project) => ({ id: _id, ...rest });
  async function get(ownerId: string, id: string) {
    const project = await projects.findOne({ _id: id, ownerId });
    if (!project) throw missing();
    return expose(project);
  }
  return {
    get,
    async list(ownerId: string) {
      return (await projects.find({ ownerId }, { projection: { files: 0 } }).sort({ updatedAt: -1 }).limit(20).toArray())
        .map(({ _id, manifestText, updatedAt, origin }) => ({ id: _id, manifestText, updatedAt, origin }));
    },
    async create(ownerId: string, content: DraftContent, origin?: ProjectOrigin) {
      const id = randomUUID();
      for (let slot = 0; slot < 20; slot++) {
        const project: Project = { ...content, _id: id, ownerId, slot, revision: 1, updatedAt: new Date().toISOString(), ...(origin ? { origin } : {}) };
        try { await projects.insertOne(project); return expose(project); }
        catch (error) { if (!(error instanceof MongoServerError) || error.code !== 11000) throw error; }
      }
      throw new CryptoError(429, 'CRYPTO_PROJECT_QUOTA', 'At most 20 private research projects can be retained per account.');
    },
    async save(ownerId: string, id: string, revision: number, content: DraftContent) {
      const project = await projects.findOneAndUpdate({ _id: id, ownerId, revision }, {
        $set: { ...content, updatedAt: new Date().toISOString() }, $inc: { revision: 1 },
      }, { returnDocument: 'after' });
      if (project) return expose(project);
      await get(ownerId, id);
      throw conflict();
    },
    async snapshot(ownerId: string, id: string, revision: number) {
      const project = await get(ownerId, id);
      if (project.revision !== revision) throw conflict();
      return project;
    },
  };
}
