import { MongoClient, Db } from "mongodb";

let client: MongoClient | null = null;
let database: Db;

export async function connectDB(): Promise<void> {
  // Checked at connect time (not import time) so a missing variable surfaces
  // as a clear startup error instead of crashing the module loader.
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is missing");
  }
  client ??= new MongoClient(uri);
  await client.connect();

  database = client.db(process.env.DATABASE_NAME || "caterpro");

  await database.command({ ping: 1 });

  console.log("MongoDB connected successfully");
}

export function getDB(): Db {
  if (!database) {
    throw new Error("Database is not connected");
  }

  return database;
}
