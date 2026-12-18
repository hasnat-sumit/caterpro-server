import { MongoClient, Db } from "mongodb";

const uri = process.env.MONGODB_URI;

if (!uri) {
  throw new Error("MONGODB_URI is missing");
}

const client = new MongoClient(uri);

let database: Db;

export async function connectDB(): Promise<void> {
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