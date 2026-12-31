import { MongoClient, Db } from 'mongodb';

const DEFAULT_DB_NAME = 'quantum_studio';
const CONNECT_TIMEOUT_MS = 30_000;

/**
 * Masks credentials from a MongoDB connection URI for safe logging.
 * Replaces username:password with '***:***' in the authority section.
 */
function maskUri(uri: string): string {
  try {
    return uri.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@');
  } catch {
    return 'mongodb+srv://***:***@<unparseable>';
  }
}

let client: MongoClient | null = null;
let db: Db | null = null;
let memoryServer: { stop: () => Promise<boolean>; getUri: () => string } | null = null;

/**
 * Initializes the MongoDB client connection.
 * Fails fast with a clear error if MONGODB_URI is missing or connection fails.
 * In development, automatically falls back to an in-memory MongoDB instance if local MongoDB is not running.
 * Credentials/URI are never logged in cleartext.
 */
export async function connectMongo(): Promise<Db> {
  const uri = process.env.MONGODB_URI;

  if (!uri && process.env.NODE_ENV !== 'development') {
    console.error(
      '[db] MONGODB_URI environment variable is not set. ' +
        'Provide a valid MongoDB connection string (e.g. mongodb+srv://user:pass@host/db).',
    );
    process.exit(1);
  }

  const dbName = process.env.MONGODB_DB_NAME || DEFAULT_DB_NAME;

  if (uri === 'memory' || process.env.USE_MEMORY_DB === 'true') {
    console.log('[db] Starting in-memory MongoDB server...');
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    memoryServer = await MongoMemoryServer.create();
    const memUri = memoryServer.getUri();
    client = new MongoClient(memUri);
    await client.connect();
    db = client.db(dbName);
    console.log(`[db] Connected to in-memory MongoDB at ${memUri}`);
    return db;
  }

  try {
    const isDev = process.env.NODE_ENV === 'development';
    client = new MongoClient(uri || 'mongodb://localhost:27017/quantum_studio', {
      connectTimeoutMS: isDev ? 3000 : CONNECT_TIMEOUT_MS,
      serverSelectionTimeoutMS: isDev ? 3000 : CONNECT_TIMEOUT_MS,
    });

    await client.connect();

    // Verify connectivity with a ping
    db = client.db(dbName);
    await db.command({ ping: 1 });

    console.log(`[db] Connected to MongoDB database "${dbName}" at ${maskUri(uri || '')}`);
    return db;
  } catch (err) {
    if (
      process.env.NODE_ENV === 'development' &&
      (!uri || uri.includes('localhost') || uri.includes('127.0.0.1'))
    ) {
      console.warn('[db] Local MongoDB unreachable. Spawning in-memory MongoDB for development...');
      try {
        const { MongoMemoryServer } = await import('mongodb-memory-server');
        memoryServer = await MongoMemoryServer.create();
        const memUri = memoryServer.getUri();
        client = new MongoClient(memUri);
        await client.connect();
        db = client.db(dbName);
        console.log(`[db] Connected to in-memory MongoDB database at ${memUri}`);
        return db;
      } catch (memErr) {
        console.error('[db] Failed to start in-memory MongoDB:', memErr);
      }
    }

    const message = err instanceof Error ? err.message : String(err);
    console.error(`[db] Failed to connect to MongoDB (${maskUri(uri || '')}): ${message}`);
    process.exit(1);
  }
}

/**
 * Returns the active MongoDB Db instance.
 * Throws if called before connectMongo().
 */
export function getDb(): Db {
  if (!db) {
    throw new Error('[db] MongoDB not connected. Call connectMongo() first.');
  }
  return db;
}

/**
 * Returns the active MongoClient instance.
 * Throws if called before connectMongo().
 */
export function getClient(): MongoClient {
  if (!client) {
    throw new Error('[db] MongoDB not connected. Call connectMongo() first.');
  }
  return client;
}

/**
 * Gracefully closes the MongoDB connection.
 */
export async function closeMongo(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    db = null;
    console.log('[db] MongoDB connection closed.');
  }
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
    console.log('[db] In-memory MongoDB stopped.');
  }
}
