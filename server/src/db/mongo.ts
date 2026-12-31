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
 * Connects to the MongoDB instance explicitly configured in MONGODB_URI.
 */
export async function connectMongo(): Promise<Db> {
  const uri = process.env.MONGODB_URI?.trim();

  if (!uri) {
    throw new Error(
      '[db] MONGODB_URI environment variable is not set. ' +
        'Set it to your MongoDB connection string before starting the API.',
    );
  }

  const dbName = process.env.MONGODB_DB_NAME || DEFAULT_DB_NAME;
  const mongoClient = new MongoClient(uri, {
    connectTimeoutMS: CONNECT_TIMEOUT_MS,
    serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS,
  });

  try {
    await mongoClient.connect();
    const database = mongoClient.db(dbName);
    await database.command({ ping: 1 });
    client = mongoClient;
    db = database;

    console.log(`[db] Connected to MongoDB database "${dbName}" at ${maskUri(uri)}`);
    return database;
  } catch (err) {
    await mongoClient.close();
    const message = err instanceof Error ? maskUri(err.message) : String(err);
    throw new Error(`[db] Failed to connect to MongoDB (${maskUri(uri)}): ${message}`);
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
}
